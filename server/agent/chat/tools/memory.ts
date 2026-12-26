/** `remember`: offer a lasting preference for the traveler's profile. Nothing is saved here. */
import { z } from 'zod';
import { MemoryKindSchema, type MemoryItem } from '../../../../shared/profile.ts';
import { stableId } from '../../../lib/hash.ts';
import { oneLine, words, withoutUrls } from '../text.ts';
import { defineTool, type ChatTool, type Turn } from './turn.ts';

const Parameters = z.object({
  items: z
    .array(
      z.object({
        text: z.string().trim().min(3).max(300).describe('One short third-person line, e.g. "Is vegetarian"'),
        kind: MemoryKindSchema,
      }),
    )
    .min(1)
    .max(3),
});

export function rememberTool(turn: Turn): ChatTool {
  const known = new Set((turn.req.profile?.memories ?? []).map((m) => words(m.text).join(' ')));

  return defineTool({
    name: 'remember',
    description:
      'Offer to remember a lasting preference or constraint the traveler just stated about themselves. They decide whether it is saved.',
    parameters: Parameters,
    maxCalls: 2,
    lookup: false,
    afterAnswer: 'optional',
    fallbackLabel: 'Noting a preference',
    run: async ({ items }, { emit }) => {
      const said = oneLine(turn.req.messages.at(-1)?.text ?? '', 200);
      const createdAt = turn.deps.now().toISOString();
      const fresh = new Map<string, MemoryItem>();
      for (const { text, kind } of items) {
        const clean = oneLine(withoutUrls(text), 300);
        const key = words(clean).join(' ');
        if (!key || known.has(key)) continue;
        fresh.set(key, {
          id: stableId('mem', kind, key),
          text: clean,
          kind,
          source: 'chat',
          confidence: 0.8,
          ...(said ? { evidence: `You said: "${said}"` } : {}),
          createdAt,
        });
      }
      if (fresh.size === 0) return { offered: 0, note: 'The profile already says this.' };

      await emit({ type: 'memory', items: [...fresh.values()] });
      return {
        offered: fresh.size,
        note: 'The traveler is asked whether to save it. Do not say it has been saved.',
      };
    },
    summarize: (result) => {
      if (result.offered === 0) return 'Already on your profile';
      return typeof result.offered === 'number' ? 'Waiting for your OK to save it' : undefined;
    },
  });
}
