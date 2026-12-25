/** Canned learning for demo mode: likes and dislikes of kinds of places. */
import type { MemoryItem, PreferenceSignal } from '../../../shared/profile.ts';
import { stableId } from '../../lib/hash.ts';
import type { MockHandlers } from '../../providers/llm/mock.ts';
import { readPayload } from '../payload.ts';

interface LearnPayload {
  memories: { id: string; text: string; kind: string }[];
  signals: PreferenceSignal[];
}

const POSITIVE = new Set<PreferenceSignal['kind']>(['like', 'added', 'locked', 'wishlist']);
const NEGATIVE = new Set<PreferenceSignal['kind']>(['dislike', 'removed', 'replaced']);

function learn({ memories = [], signals = [] }: Partial<LearnPayload>) {
  const tally = new Map<string, { score: number; titles: string[]; at: string }>();
  for (const signal of signals) {
    const activity = signal.activity;
    const delta = POSITIVE.has(signal.kind) ? 1 : NEGATIVE.has(signal.kind) ? -1 : 0;
    if (!activity || delta === 0) continue;
    const topic = (activity.tags?.[0] ?? activity.type).replaceAll('_', ' ');
    const entry = tally.get(topic) ?? { score: 0, titles: [], at: signal.at };
    entry.score += delta;
    entry.titles.push(activity.title);
    entry.at = signal.at;
    tally.set(topic, entry);
  }

  const suggestions: MemoryItem[] = [];
  const contradicted: string[] = [];
  for (const [topic, { score, titles, at }] of tally) {
    if (score === 0) continue;
    const likes = score > 0;
    const text = `${likes ? 'Enjoys' : 'Not keen on'} ${topic} stops.`;
    suggestions.push({
      id: stableId('mem', text),
      text,
      kind: likes ? 'like' : 'dislike',
      source: 'feedback',
      confidence: Math.min(0.9, 0.4 + Math.abs(score) * 0.15),
      evidence: titles.slice(0, 3).join(', ').slice(0, 300),
      createdAt: at,
    });
    const opposite = likes ? 'dislike' : 'like';
    contradicted.push(
      ...memories.filter((m) => m.kind === opposite && m.text.toLowerCase().includes(topic)).map((m) => m.id),
    );
  }
  return { suggestions: suggestions.slice(0, 5), contradicted };
}

export const mockHandlers: MockHandlers = {
  object: { 'profile.learn': (ctx) => learn(readPayload<LearnPayload>(ctx)) },
};
