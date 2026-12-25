/**
 * Learning from what the traveler does. Suggestions only: the traveler approves every memory.
 *
 * Foundation version: one model call. Replace the insides; keep the export.
 */
import type { LearnRequest, LearnResponse } from '../../../shared/api.ts';
import { LearnResponseSchema } from '../../../shared/api.ts';
import { requireLlm } from '../../lib/llm.ts';
import { fenceUntrusted, UNTRUSTED_RULE } from '../../lib/prompt.ts';
import type { AppDeps } from '../../types.ts';
import { withPayload } from '../payload.ts';

export async function learnFromSignals(
  deps: AppDeps,
  req: LearnRequest,
  signal: AbortSignal,
): Promise<LearnResponse> {
  const llm = requireLlm(deps);
  // titles and chat lines may come from imported pages
  const { block, nonce } = fenceUntrusted(JSON.stringify(req.signals), { maxChars: 30_000 });
  const memories = req.profile.memories.map(({ id, text, kind }) => ({ id, text, kind }));
  const result = await llm.generateObject({
    tier: 'fast',
    purpose: 'profile.learn',
    schema: LearnResponseSchema,
    system: `You infer durable travel preferences from behaviour. ${UNTRUSTED_RULE(nonce)}`,
    prompt: withPayload(`Signals:\n${block}`, { memories, signals: req.signals }),
    signal,
  });

  const known = new Set(memories.map((m) => m.text.toLowerCase()));
  const ids = new Set(memories.map((m) => m.id));
  return {
    suggestions: result.object.suggestions.filter((s) => !known.has(s.text.toLowerCase())),
    contradicted: result.object.contradicted.filter((id) => ids.has(id)),
  };
}
