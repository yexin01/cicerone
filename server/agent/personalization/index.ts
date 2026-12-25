/**
 * Learning from what the traveler does. Suggestions only: the traveler approves every memory, and
 * nothing is stored here. Code finds the patterns; one small model call words them.
 */
import { z } from 'zod';
import type { LearnRequest, LearnResponse } from '../../../shared/api.ts';
import { MemoryKindSchema, type MemoryItem } from '../../../shared/profile.ts';
import { stableId } from '../../lib/hash.ts';
import { requireLlm } from '../../lib/llm.ts';
import { fenceUntrusted, UNTRUSTED_RULE } from '../../lib/prompt.ts';
import type { AppDeps } from '../../types.ts';
import { oneLine, withoutUrls, words } from '../chat/text.ts';
import { contentWords, findPatterns, polarity, similarity, type Pattern } from './patterns.ts';

const MAX_SUGGESTIONS = 5;
const MAX_MEMORIES_SENT = 60;
const SIMILAR = 0.5;

const PhrasedSchema = z.object({
  memories: z.array(
    z.object({
      patternId: z.string(),
      text: z.string().min(1),
      kind: MemoryKindSchema,
      confidence: z.number(),
    }),
  ),
  contradicted: z.array(z.string()),
});
type Phrased = z.infer<typeof PhrasedSchema>['memories'][number];

/** How sure we can be is bounded by how much evidence there is, whatever the model says. */
function confidence(pattern: Pattern, claimed: number): number {
  const value =
    pattern.source === 'statement'
      ? Math.min(0.95, Math.max(0.5, claimed))
      : Math.min(claimed, 0.9, 0.35 + 0.15 * pattern.count);
  return Math.round(Math.max(0, value) * 100) / 100;
}

/** A new memory, or an update of the one it rewords. `undefined` when it adds nothing. */
function toMemory(
  phrased: Phrased,
  pattern: Pattern,
  existing: MemoryItem[],
  now: string,
): MemoryItem | undefined {
  const text = oneLine(withoutUrls(phrased.text), 300);
  const key = words(text).join(' ');
  if (!key || existing.some((m) => words(m.text).join(' ') === key)) return undefined;

  // a liked or disliked topic is exactly what the behaviour showed; a constraint stays one
  const kind = pattern.source === 'signals' || pattern.kind === 'constraint' ? pattern.kind : phrased.kind;
  const sure = confidence(pattern, phrased.confidence);
  const [closest] = existing
    .filter((m) => polarity(m.kind) === polarity(kind))
    .map((memory) => ({ memory, score: similarity(memory.text, text) }))
    .filter(({ score }) => score >= SIMILAR)
    .sort((a, b) => b.score - a.score);
  const old = closest?.memory;

  return {
    id: old?.id ?? stableId('mem', kind, [...contentWords(text)].sort().join(' ') || key),
    text,
    kind,
    source: old?.source ?? (pattern.source === 'statement' ? 'chat' : 'feedback'),
    confidence: Math.max(sure, old?.confidence ?? 0),
    evidence: pattern.evidence,
    createdAt: old?.createdAt ?? now,
    ...(old ? { updatedAt: now } : {}),
  };
}

export async function learnFromSignals(
  deps: AppDeps,
  req: LearnRequest,
  signal: AbortSignal,
): Promise<LearnResponse> {
  const existing = req.profile.memories;
  const { fresh, contradicted } = findPatterns(req.profile, req.signals);
  if (fresh.length === 0) return { suggestions: [], contradicted };

  const llm = requireLlm(deps);
  // topics, titles and memories may all come from imported pages
  const data = {
    patterns: fresh.map(({ id, source, kind, topic, count, evidence }) => ({
      id,
      source,
      kind,
      topic,
      count,
      evidence,
    })),
    memories: existing
      // ids are ours and short; a long one would push the data past its limit and cut it apart
      .filter((m) => m.id.length <= 100)
      .slice(-MAX_MEMORIES_SENT)
      .map(({ id, text, kind }) => ({ id, text: oneLine(text, 200), kind })),
  };
  const { block, nonce } = fenceUntrusted(JSON.stringify(data), { maxChars: 40_000 });
  const language = req.profile.preferences.language;
  const result = await llm.generateObject({
    tier: 'fast',
    purpose: 'profile.learn',
    schema: PhrasedSchema,
    system: [
      'You word travel preferences for a traveler to approve. Each pattern already has enough evidence.',
      'For every pattern write one short, specific line without "I" or a name, such as "Prefers family-run trattorias to fine dining", with its patternId, kind and your confidence from 0 to 1. Say only what the pattern shows.',
      'In `contradicted`, list the ids of existing memories that a pattern goes against.',
      language
        ? `Write in this language: ${oneLine(language, 12)}.`
        : 'Write in the language of the patterns.',
      UNTRUSTED_RULE(nonce),
    ].join('\n'),
    prompt: `Patterns and existing memories:\n${block}`,
    signal,
  });

  const now = deps.now().toISOString();
  const waiting = new Map(fresh.map((p) => [p.id, p]));
  const suggestions = new Map<string, MemoryItem>();
  for (const phrased of result.object.memories) {
    const pattern = waiting.get(phrased.patternId);
    if (!pattern) continue;
    waiting.delete(pattern.id);
    const memory = toMemory(phrased, pattern, existing, now);
    const repeated = [...suggestions.values()].some((s) => s.text === memory?.text);
    if (memory && !repeated && !suggestions.has(memory.id)) suggestions.set(memory.id, memory);
  }
  const kept = [...suggestions.values()].slice(0, MAX_SUGGESTIONS);

  const ids = new Set(existing.map((m) => m.id));
  const updated = new Set(kept.map((m) => m.id));
  return {
    suggestions: kept,
    contradicted: [...new Set([...contradicted, ...result.object.contradicted])].filter(
      (id) => ids.has(id) && !updated.has(id),
    ),
  };
}
