/**
 * Canned chat behaviour for demo mode. Trigger words pick the tools, so every kind of chat event can
 * be shown without a model.
 */
import type { ItineraryOp } from '../../../shared/ops.ts';
import type { MockAgentHandler, MockHandlers } from '../../providers/llm/mock.ts';
import { chunks } from '../payload.ts';

interface PlanView {
  destination?: string;
  days?: {
    dayNumber: number;
    activities: { id: string; title: string; isLocked: boolean; type: string }[];
  }[];
}

function proposeEdit(text: string, plan: PlanView): { summary: string; ops: ItineraryOp[] } | undefined {
  const days = plan.days ?? [];
  const asked = Number(/day\s*(\d+)/i.exec(text)?.[1]);
  const day = days.find((d) => d.dayNumber === asked) ?? days[0];
  if (!day) return undefined;
  const target = day.activities.findLast((a) => !a.isLocked && a.type !== 'logistics');

  if (/\b(remove|delete|cancel|skip)\b/i.test(text) && target) {
    return {
      summary: `Remove ${target.title} from day ${day.dayNumber}`,
      ops: [{ op: 'remove_activity', activityId: target.id }],
    };
  }
  const next = days.find((d) => d.dayNumber === day.dayNumber + 1) ?? days.find((d) => d !== day);
  if (/\b(move|postpone|swap)\b/i.test(text) && target && next) {
    return {
      summary: `Move ${target.title} to day ${next.dayNumber}`,
      ops: [{ op: 'move_activity', activityId: target.id, toDayNumber: next.dayNumber }],
    };
  }
  return {
    summary: `Add a coffee break to day ${day.dayNumber}`,
    ops: [
      {
        op: 'add_activity',
        dayNumber: day.dayNumber,
        activity: { title: 'Coffee break', type: 'food', time: '16:00', durationMinutes: 30 },
      },
    ],
  };
}

const agent: MockAgentHandler = async function* (ctx, api) {
  const text = ctx.lastUserText.trim();
  const has = (name: string) => ctx.tools.some((t) => t.name === name);
  let answered = false;
  const say = function* (sentence: string) {
    yield* chunks(answered ? ` ${sentence}` : sentence);
    answered = true;
  };

  const preference =
    /\b(?:remember(?: that)?|i am|i'm|i love|i like|i hate|i don't like|we love|vegetarian|vegan)\b/i;
  if (preference.test(text)) {
    const kind = /hate|don't like/i.test(text)
      ? 'dislike'
      : /vegetarian|vegan|allerg|can't/i.test(text)
        ? 'constraint'
        : 'like';
    await api.call('remember_preference', { text: text.slice(0, 300), kind });
    yield* say('Noted. I will keep that in mind.');
  }

  if (/\b(weather|today|tonight|strikes?|open now|news|latest|live)\b/i.test(text) && has('search_web')) {
    await api.call('search_web', { query: text.slice(0, 300) });
    yield* say('I checked the web; the answer is below with its sources.');
  }

  if (/\b(add|remove|delete|cancel|skip|swap|replace|change|move|postpone)\b/i.test(text)) {
    if (!has('get_itinerary')) {
      yield* say('Open a trip first and I can suggest changes to it.');
    } else {
      const edit = proposeEdit(text, (await api.call('get_itinerary', {})) as PlanView);
      if (edit) {
        await api.call('propose_changes', edit);
        yield* say(`Here is a suggestion: ${edit.summary}. Apply it if you like it.`);
      }
    }
  } else if (
    /\b(find|search|where|restaurants?|museums?|coffee|eat|dinner|lunch|bars?|parks?)\b/i.test(text)
  ) {
    const found = (await api.call('search_places', { query: text.slice(0, 200) })) as { name: string }[];
    yield* say(
      Array.isArray(found) && found.length > 0
        ? `I found a few options. ${found[0]?.name} looks like a good start.`
        : 'I could not find anything for that.',
    );
  }

  if (/\b(sources?|cite|wikipedia|history of)\b/i.test(text)) {
    const topic = /(?:history of|about)\s+(.+?)[?.!]*$/i.exec(text)?.[1] ?? text;
    await api.call('cite_sources', { topic: topic.slice(0, 200) });
    yield* say('These sources are a good place to read more.');
  }

  if (!answered) {
    yield* say(
      'I am running in demo mode. Ask me to find places, change your plan, check something live or remember a preference.',
    );
  }
};

export const mockHandlers: MockHandlers = {
  agent: { 'chat.agent': agent },
  text: {
    'chat.grounded': (ctx) =>
      `Demo answer for "${ctx.lastUserText.slice(0, 120)}": nothing unusual is reported. This is not a real web search.`,
  },
};
