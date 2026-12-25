/**
 * Behaviour of the foundation planner in demo mode. Whoever replaces the pipeline owns this file;
 * the route contract is covered in `server/routes`.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { PlanStreamEvent, RefineRequest } from '../../../shared/api.ts';
import { ItinerarySchema, type Itinerary, type TripInput } from '../../../shared/schemas.ts';
import { tripInput } from '../../routes/fixtures.ts';
import { createTestDeps, TEST_NOW } from '../../testing.ts';
import { generateTrip, parseTripText, refineTrip, suggestAlternatives, verifyTrip } from './index.ts';

const deps = createTestDeps();
const signal = new AbortController().signal;
const STAGES = ['research', 'candidates', 'draft', 'verify', 'routes', 'schedule', 'finalize'];
const EVERY_STEP = STAGES.flatMap((s) => [`${s}:start`, `${s}:done`]);

const steps = (events: PlanStreamEvent[]) =>
  events.flatMap((e) => (e.type === 'stage' ? [`${e.stage}:${e.status}`] : []));
const titles = (it: Itinerary) => it.days.map((d) => d.activities.map((a) => a.title));

function resultOf(events: PlanStreamEvent[]) {
  const last = events.at(-1);
  if (last?.type !== 'result') throw new Error('The last event is not a result');
  return last;
}

async function generate(input: TripInput = tripInput) {
  const events: PlanStreamEvent[] = [];
  await generateTrip(deps, { input }, (e) => void events.push(e), signal);
  return events;
}

async function refine(req: Omit<RefineRequest, 'mode'> & { mode?: RefineRequest['mode'] }) {
  const events: PlanStreamEvent[] = [];
  await refineTrip(deps, { mode: 'refine', ...req }, (e) => void events.push(e), signal);
  return events;
}

let events: PlanStreamEvent[];
let itinerary: Itinerary;

beforeAll(async () => {
  events = await generate();
  itinerary = resultOf(events).itinerary;
});

const firstActivity = () => itinerary.days[0]?.activities[0]?.id ?? '';

describe('generateTrip', () => {
  it('reports every stage, an outline and then the result', () => {
    expect(steps(events)).toEqual(EVERY_STEP);
    const types = events.map((e) => e.type);
    expect(types.indexOf('outline')).toBeGreaterThan(0);
    expect(types.at(-1)).toBe('result');
  });

  it('plans a complete, consistent itinerary', () => {
    ItinerarySchema.parse(itinerary);
    expect(itinerary.days.map((d) => d.date)).toEqual(['2027-04-05', '2027-04-06', '2027-04-07']);
    expect(itinerary).toMatchObject({
      destination: 'Rome',
      countryCode: 'IT',
      timeZone: 'Europe/Rome',
      createdAt: new Date(TEST_NOW).toISOString(),
      generatedBy: { mode: 'mock', model: 'mock-smart' },
    });
    for (const day of itinerary.days) {
      expect(day.activities.length).toBeGreaterThan(2);
      const times = day.activities.map((a) => a.time);
      expect(times).toEqual([...times].sort());
      day.activities.forEach((activity, i) => {
        expect(activity.coordinates).toBeDefined();
        expect(activity.place?.provider).toBe('mock');
        expect(activity.leg === undefined).toBe(i === day.activities.length - 1);
        if (activity.leg) {
          expect(activity.leg.options.map((o) => o.id)).toContain(activity.leg.selectedOptionId);
        }
      });
    }
    const names = titles(itinerary).flat();
    expect(new Set(names).size).toBe(names.length);
    const ids = itinerary.days.flatMap((d) => d.activities.map((a) => a.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('gives the same plan for the same request', async () => {
    await expect(generate()).resolves.toEqual(events);
  });

  it('includes must-visit places', async () => {
    const lisbon = resultOf(await generate({ ...tripInput, destination: 'Lisbon', mustVisit: 'LX Factory' }));
    expect(titles(lisbon.itinerary).flat()).toContain('LX Factory');
  });

  it('plans for a city outside the gazetteer', async () => {
    const other = resultOf(await generate({ ...tripInput, destination: 'Ljubljana' }));
    expect(other.itinerary.days[0]?.activities[0]?.title).toContain('Ljubljana');
  });

  it('stops when cancelled', async () => {
    await expect(
      generateTrip(deps, { input: tripInput }, () => {}, AbortSignal.abort()),
    ).rejects.toMatchObject({ code: 'aborted' });
  });
});

describe('refineTrip', () => {
  it('returns a visibly changed itinerary with a summary, the same way every time', async () => {
    const req = { itinerary, instruction: 'something else for dinner', dayNumber: 2 };
    const first = await refine(req);
    expect(steps(first)).toEqual(EVERY_STEP);
    const result = resultOf(first);
    expect(titles(result.itinerary)[1]).not.toEqual(titles(itinerary)[1]);
    expect(titles(result.itinerary)[0]).toEqual(titles(itinerary)[0]);
    expect(result.changeSummary).toMatch(/^Swapped .+ for .+\.$/);
    await expect(refine(req)).resolves.toEqual(first);
  });

  it('leaves locked stops alone', async () => {
    const locked = structuredClone(itinerary);
    for (const activity of locked.days[0]?.activities ?? []) activity.isLocked = true;
    const result = resultOf(await refine({ itinerary: locked, instruction: 'change it all', dayNumber: 1 }));
    expect(titles(result.itinerary)[0]).toEqual(titles(locked)[0]);
    expect(result.itinerary.days[0]?.summary).toContain('change it all');
  });

  it('rejects a day that is not part of the trip', async () => {
    await expect(refine({ itinerary, instruction: 'x', dayNumber: 9 })).rejects.toMatchObject({
      code: 'bad_request',
    });
  });
});

describe('the other entry points', () => {
  it('verifies real stops', async () => {
    const { checks, provider } = await verifyTrip(deps, { itinerary }, signal);
    expect(provider).toBe('mock');
    expect(checks).toHaveLength(itinerary.days.flatMap((d) => d.activities).length);
    expect(checks[0]).toMatchObject({ verification: 'verified', openAtScheduledTime: true });
    expect(checks[0]?.hoursForDay).toMatch(/^Mon /);
  });

  it('proposes swaps as operations and refuses an unknown activity', async () => {
    const activityId = firstActivity();
    const { alternatives } = await suggestAlternatives(deps, { itinerary, activityId }, signal);
    expect(alternatives.length).toBeGreaterThan(0);
    expect(alternatives[0]?.ops[0]).toMatchObject({ op: 'replace_activity', activityId });
    await expect(suggestAlternatives(deps, { itinerary, activityId: 'nope' }, signal)).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('reads a free-text request and asks for what is missing', async () => {
    const parsed = await parseTripText(deps, { text: 'somewhere with great food' }, signal);
    expect(parsed.missing).toEqual(['destination', 'startDate', 'durationDays', 'travelers']);
    expect(parsed.questions).toHaveLength(2);
    expect(parsed.draft.interests).toEqual(['food']);
  });
});
