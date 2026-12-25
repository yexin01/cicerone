import { describe, expect, it } from 'vitest';
import { ChatRequestSchema } from '../../../shared/api.ts';
import { placeSummary, sampleItinerary } from '../../test/msw/fixtures.ts';
import {
  HISTORY_CHARS,
  HISTORY_MESSAGES,
  HISTORY_MESSAGE_CHARS,
  buildChatRequest,
  historyFor,
} from './request.ts';
import { newReply, type Entry, type ReplyPart } from './thread.ts';

const at = '2026-05-01T10:00:00.000Z';
const user = (text: string): Entry => ({ role: 'user', id: text.slice(0, 20), text, createdAt: at });
const reply = (text: string, ...parts: ReplyPart[]): Entry => ({
  ...newReply(`r-${text.slice(0, 20)}`, at),
  status: 'done',
  parts: [...(text ? [{ kind: 'text' as const, text }] : []), ...parts],
});
const none = () => undefined;
const turns = (messages: ReturnType<typeof historyFor>) => messages.filter((m) => !m.isSystem);
const conversation = (length: number, filler = '') =>
  Array.from({ length }, (_, i) =>
    i % 2 ? reply(`answer ${i} ${filler}`) : user(`question ${i} ${filler}`),
  );

describe('history', () => {
  it('keeps the opening question and the latest turns, ending with the new message', () => {
    const history = turns(historyFor([...conversation(60), user('the new one')], none));
    expect(history).toHaveLength(HISTORY_MESSAGES);
    expect(history[0]?.text).toContain('question 0');
    expect(history.at(-1)).toMatchObject({ role: 'user', text: 'the new one' });
    expect(history.at(-2)?.text).toContain('answer 59');
  });

  it('stays within the character budget and clips long messages', () => {
    const history = historyFor([...conversation(30, 'x'.repeat(10_000)), user('go')], none);
    expect(history.every((m) => m.text.length <= HISTORY_MESSAGE_CHARS)).toBe(true);
    expect(history.reduce((sum, m) => sum + m.text.length, 0)).toBeLessThanOrEqual(HISTORY_CHARS);
    expect(history.at(-1)?.text).toBe('go');
  });

  it('leaves out replies that said nothing', () => {
    const history = historyFor([user('one'), reply(''), user('two')], none);
    expect(history.map((m) => m.text)).toEqual(['one', 'two']);
  });

  it('notes what was shown and what became of a suggestion', () => {
    const history = historyFor(
      [
        user('find'),
        reply(
          'Here.',
          {
            kind: 'places',
            places: [
              placeSummary({ name: 'Market' }),
              placeSummary({ provider: 'google', id: 'g', name: 'Googled' }),
            ],
          },
          {
            kind: 'grounded',
            answer: { text: 'LIVE-TEXT', grounding: { sources: [] }, generatedAt: at },
          },
          {
            kind: 'proposal',
            proposalId: 'p1',
            basis: '',
            change: {
              id: 'c',
              summary: 'Drop the Uffizi',
              ops: [{ op: 'remove_activity', activityId: 'u' }],
            },
          },
        ),
        user('and now?'),
      ],
      () => 'applied',
    );
    const notes = history.filter((m) => m.isSystem).map((m) => m.text);
    expect(notes).toEqual([
      'Place cards shown: Market',
      'A live web answer with its sources was shown.',
      'Suggested change the traveler applied: Drop the Uffizi',
    ]);
    expect(JSON.stringify(history)).not.toContain('LIVE-TEXT');
    expect(JSON.stringify(history)).not.toContain('Googled');
  });

  it('sends at most the latest notes, and never more than the contract takes', () => {
    const shown = reply('ok', { kind: 'places', places: [placeSummary()] });
    const long = Array.from({ length: 40 }, (_, i) => (i % 2 ? shown : user(`q${i}`)));
    const history = historyFor([...long, user('end')], none);
    expect(history.filter((m) => m.isSystem)).toHaveLength(8);
    expect(history.length).toBeLessThanOrEqual(60);
  });
});

describe('the request', () => {
  const base = { entries: [user('hello')], statusOf: none, now: new Date(2026, 4, 4, 14, 5) };

  it('carries the plan without route geometry, the context and the traveler’s own clock', () => {
    const trip = sampleItinerary();
    const first = trip.days[0]?.activities[0];
    if (first) {
      first.leg = {
        options: [
          { id: 'walk', mode: 'walk', label: 'Walk', durationMinutes: 5, polyline: 'abc123', source: 'osrm' },
        ],
        selectedOptionId: 'walk',
      };
    }
    const request = buildChatRequest({
      ...base,
      trip,
      profile: undefined,
      context: { selectedDayNumber: 1, selectedActivityId: 'duomo', userLocation: { lat: 1, lng: 2 } },
    });
    expect(ChatRequestSchema.safeParse(request).success).toBe(true);
    expect(request.context).toEqual({
      selectedDayNumber: 1,
      selectedActivityId: 'duomo',
      userLocation: { lat: 1, lng: 2 },
      today: '2026-05-04',
      localTime: '14:05',
    });
    expect(request.itinerary?.id).toBe(trip.id);
    expect(JSON.stringify(request)).not.toContain('abc123');
    expect(request).not.toHaveProperty('profile');
  });

  it('carries the profile when given one', () => {
    const profile = { version: 1 as const, interests: ['art'] };
    const request = buildChatRequest({ ...base, trip: undefined, context: {}, profile: profile as never });
    expect(request.profile).toBe(profile);
    expect(request).not.toHaveProperty('itinerary');
  });
});
