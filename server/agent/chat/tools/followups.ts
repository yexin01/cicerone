/** `suggest_followups`: up to four short things the traveler might ask next. */
import { z } from 'zod';
import { oneLine, withoutUrls } from '../text.ts';
import { defineTool, type ChatTool, type Turn } from './turn.ts';

const Parameters = z.object({
  prompts: z.array(z.string().trim().min(1).max(200)).min(1).max(8),
});

export function suggestFollowupsTool(turn: Turn): ChatTool {
  return defineTool({
    name: 'suggest_followups',
    description:
      'Offer up to four short next messages, written as the traveler would type them. Call it together with your final answer, after the text.',
    parameters: Parameters,
    maxCalls: 1,
    lookup: false,
    afterAnswer: 'end',
    fallbackLabel: 'Suggesting what to ask next',
    run: async ({ prompts }, { emit }) => {
      // a suggestion is sent back as the traveler's own message, so it carries no link
      const clean = [...new Set(prompts.map((p) => oneLine(withoutUrls(p), 80)).filter(Boolean))].slice(0, 4);
      if (clean.length === 0) return { error: 'No usable suggestions.' };
      turn.flags.suggested = true;
      await emit({ type: 'suggestions', prompts: clean });
      return { shown: clean.length };
    },
  });
}
