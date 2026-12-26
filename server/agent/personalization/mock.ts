/** Canned wording for demo mode: the same patterns, phrased by rule. */
import type { MockHandlers, MockLlmContext } from '../../providers/llm/mock.ts';
import type { Pattern } from './patterns.ts';

interface Given {
  patterns: Pattern[];
}

/** The data is the one JSON line inside the fence. */
function read(ctx: MockLlmContext): Given {
  const json = ctx.lastUserText.split('\n').find((line) => line.startsWith('{'));
  return json ? (JSON.parse(json) as Given) : { patterns: [] };
}

export const mockHandlers: MockHandlers = {
  object: {
    'profile.learn': (ctx) => ({
      memories: read(ctx).patterns.map((pattern) => ({
        patternId: pattern.id,
        text: `${pattern.kind === 'like' ? 'Enjoys' : 'Not keen on'} ${pattern.topic} stops.`,
        confidence: 0.9,
      })),
      contradicted: [],
    }),
  },
};
