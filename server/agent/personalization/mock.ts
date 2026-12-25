/** Canned wording for demo mode: the same patterns, phrased by rule. */
import type { MemoryKind } from '../../../shared/profile.ts';
import type { MockHandlers, MockLlmContext } from '../../providers/llm/mock.ts';

interface Given {
  patterns: { id: string; source: string; kind: MemoryKind; topic: string; count: number }[];
}

/** The data is the one JSON line inside the fence. */
function read(ctx: MockLlmContext): Given {
  const json = ctx.lastUserText.split('\n').find((line) => line.startsWith('{'));
  return json ? (JSON.parse(json) as Given) : { patterns: [] };
}

const REWORD: [RegExp, string][] = [
  [/^.*?\b(?:i am|i'm|we are|we're) (?:a |an )?/i, 'Is '],
  [/^.*?\b(?:i|we) (?:have|has) /i, 'Has '],
  [/^.*?\b(?:i|we) (?:can't|cannot) /i, 'Cannot '],
  [/^.*?\b(?:i|we) (?:don't|do not) (?:like|enjoy) /i, 'Dislikes '],
  [/^.*?\b(?:i|we) (?:don't|do not|never) /i, 'Does not '],
  [
    /^.*?\b(?:i|we) (?:really |absolutely |generally |always |usually |just |also )?(hate|dislike|avoid|love|like|enjoy|prefer|adore)\b/i,
    '$1s',
  ],
];

function phrase(pattern: Given['patterns'][number]): string {
  if (pattern.source === 'signals') {
    return `${pattern.kind === 'like' ? 'Enjoys' : 'Not keen on'} ${pattern.topic} stops.`;
  }
  const rule = REWORD.find(([match]) => match.test(pattern.topic));
  const line = rule ? pattern.topic.replace(rule[0], rule[1]) : `Said: "${pattern.topic}"`;
  return `${line.charAt(0).toUpperCase()}${line.slice(1)}`;
}

export const mockHandlers: MockHandlers = {
  object: {
    'profile.learn': (ctx) => ({
      memories: read(ctx).patterns.map((pattern) => ({
        patternId: pattern.id,
        text: phrase(pattern),
        kind: pattern.kind,
        confidence: pattern.source === 'statement' ? 0.85 : 0.9,
      })),
      contradicted: [],
    }),
  },
};
