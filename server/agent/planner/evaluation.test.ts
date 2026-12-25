/**
 * Plan quality in demo mode: whatever the input, the finished trip has to hold these properties.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { PlanStreamEventSchema } from '../../../shared/api.ts';
import {
  ARRIVAL_BUFFER_MINUTES,
  checkOpen,
  computeBudget,
  dayEndMinutes,
  DEPARTURE_BUFFER_MINUTES,
  parseTime,
  timelineStarts,
} from '../../../shared/engine/index.ts';
import { paceSettings, type Pace } from '../../../shared/personalization.ts';
import { ItinerarySchema, type Itinerary, type TripInput } from '../../../shared/schemas.ts';
import { MONDAY, plan, refine, stopsOf, testDeps } from './testkit.ts';

const arrival = (time: string) => ({ type: 'flight' as const, location: 'FCO', time });

interface Case {
  name: string;
  input: Partial<TripInput> & Record<string, unknown>;
  profile?: unknown;
}

const STAY = { name: 'Hotel Aurora', address: 'Via del Corso 1' };

const CASES: Case[] = [
  { name: 'one day', input: { durationDays: 1, interests: ['history'] } },
  { name: 'three days', input: { durationDays: 3, interests: ['food', 'art'] } },
  { name: 'seven days', input: { durationDays: 7, interests: ['history', 'nature'] } },
  {
    name: 'a late arrival and an evening train home',
    input: {
      durationDays: 3,
      logistics: {
        arrival: arrival('19:30'),
        departure: { type: 'train', location: 'Termini', time: '17:00' },
        accommodation: STAY,
      },
    },
  },
  { name: 'a relaxed pace', input: { durationDays: 3, preferences: { pace: 'relaxed' } } },
  { name: 'a packed pace', input: { durationDays: 3, preferences: { pace: 'packed' } } },
  {
    name: 'a wheelchair user',
    input: { durationDays: 3 },
    profile: { preferences: { mobility: 'wheelchair' } },
  },
  {
    name: 'a must-see that is closed on the first day',
    // a Sunday, when the Vatican Museums are shut
    input: { startDate: '2027-04-04', durationDays: 3, mustVisit: 'Vatican Museums' },
  },
  { name: 'a small budget', input: { durationDays: 2, budgetAmount: 40, currency: 'EUR' } },
  { name: 'a city the demo data does not know', input: { destination: 'Ljubljana', durationDays: 2 } },
];

const NOT_PLACES = new Set(['logistics', 'blocked', 'transport', 'custom']);

const paceOf = (c: Case) => (c.input.preferences as { pace?: Pace } | undefined)?.pace;

/** The hours a traveler of this case can be out on a day, worked out apart from the planner. */
function expectedWindow(c: Case, itinerary: Itinerary, dayNumber: number) {
  const pace = paceSettings(paceOf(c));
  let start = parseTime(pace.dayStart);
  let end = dayEndMinutes(pace.dayEnd, start) as number;
  const { arrival: coming, departure: going } = itinerary.logistics;
  if (dayNumber === 1 && coming.time) {
    start = Math.max(start, parseTime(coming.time) + ARRIVAL_BUFFER_MINUTES[coming.type]);
  }
  if (dayNumber === itinerary.days.length && going.time) {
    end = Math.min(end, parseTime(going.time) - DEPARTURE_BUFFER_MINUTES[going.type]);
  }
  return { start, end };
}

describe.each(CASES)('a demo plan for $name', (c) => {
  const deps = testDeps();
  let run: Awaited<ReturnType<typeof plan>>;
  let trip: Itinerary;

  beforeAll(async () => {
    run = await plan(c.input, { deps, profile: c.profile });
    trip = run.itinerary;
  });

  it('streams the documented events in order', () => {
    for (const event of run.events) expect(PlanStreamEventSchema.safeParse(event).success).toBe(true);
    const stages = run.events.flatMap((e) =>
      e.type === 'stage' && e.status !== 'done' ? [e.stage] : e.type === 'outline' ? ['outline'] : [],
    );
    expect(stages).toEqual([
      'research',
      'candidates',
      'draft',
      'outline',
      'verify',
      'routes',
      'schedule',
      'finalize',
    ]);
    expect(run.events.at(-1)?.type).toBe('result');
    expect(run.events.filter((e) => e.type === 'error' || e.type === 'result')).toHaveLength(1);
  });

  it('is a valid trip with a plan for every day', () => {
    expect(ItinerarySchema.safeParse(trip).success).toBe(true);
    const days = c.input.durationDays as number;
    expect(trip.days.map((d) => d.dayNumber)).toEqual(Array.from({ length: days }, (_, i) => i + 1));
    expect(trip.days[0]?.date).toBe(c.input.startDate ?? MONDAY);
    // the arrival day of a late landing may hold dinner and nothing else, never nothing at all
    for (const day of trip.days) expect(day.activities.length, `day ${day.dayNumber}`).toBeGreaterThan(0);
    const stops = stopsOf(trip);
    expect(new Set(stops.map((a) => a.id)).size).toBe(stops.length);
    const places = stops.flatMap((a) => (a.place ? [a.place.id] : []));
    expect(new Set(places).size).toBe(places.length);
  });

  it('confirms every stop or says that it could not', () => {
    for (const a of stopsOf(trip)) {
      const flagged = a.warnings?.some((w) => w.code === 'unverified_place') ?? false;
      expect(NOT_PLACES.has(a.type) || a.verification === 'verified' || flagged, a.title).toBe(true);
    }
  });

  it('keeps each day in order, inside its hours and within its pace', () => {
    for (const day of trip.days) {
      const starts = timelineStarts(day.activities) as number[];
      const { start, end } = expectedWindow(c, trip, day.dayNumber);
      day.activities.forEach((a, i) => {
        const from = starts[i] as number;
        const until = from + a.durationMinutes;
        const label = `day ${day.dayNumber} ${a.time} ${a.title}`;
        expect(from, label).toBeGreaterThanOrEqual(start);
        if (a.type !== 'nightlife') expect(until, label).toBeLessThanOrEqual(end);
        if (i + 1 < starts.length) expect(starts[i + 1], label).toBeGreaterThanOrEqual(until);
      });
      expect(day.activities.length).toBeLessThanOrEqual(paceSettings(paceOf(c)).maxActivitiesPerDay);
    }
  });

  it('plans nothing at a time it is closed without saying so', async () => {
    for (const day of trip.days) {
      const starts = timelineStarts(day.activities) as number[];
      for (const [i, a] of day.activities.entries()) {
        if (!a.place) continue;
        const details = await deps.places.getDetails(a.place.id, { nameHint: a.title });
        if (!details?.openingHours) continue;
        const { status } = checkOpen(details.openingHours, day.date, starts[i] as number, a.durationMinutes);
        const flagged = a.warnings?.some((w) => w.code === 'closed') ?? false;
        expect(status === 'open' || status === 'unknown' || flagged, `${day.date} ${a.time} ${a.title}`).toBe(
          true,
        );
      }
    }
  });

  it('has a way from each located stop to the next', () => {
    for (const day of trip.days) {
      day.activities.slice(0, -1).forEach((a, i) => {
        if (!a.coordinates || !day.activities[i + 1]?.coordinates) return;
        expect(
          a.leg?.options.some((o) => o.id === a.leg?.selectedOptionId),
          a.title,
        ).toBe(true);
      });
      expect(day.activities.at(-1)?.leg).toBeUndefined();
    }
  });

  it('adds up', () => {
    const budget = computeBudget(trip);
    expect(budget.byDay.reduce((sum, d) => sum + d.total, 0)).toBeCloseTo(budget.total, 2);
    const given = c.input.budgetAmount as number | undefined;
    if (given === undefined) {
      expect(trip.totalBudget).toBeGreaterThanOrEqual(budget.total);
    } else {
      expect(trip.totalBudget).toBe(given);
      if (budget.total > given) expect(run.warnings?.map((w) => w.code)).toContain('over_budget');
    }
  });

  it('keeps locked stops exactly as they are through a refinement', async () => {
    const locked: Itinerary = {
      ...trip,
      days: trip.days.map((d) => ({
        ...d,
        activities: d.activities.map((a, i) => (i % 2 === 0 ? { ...a, isLocked: true } : a)),
      })),
    };
    const frozen = (it: Itinerary) =>
      it.days.flatMap((d) =>
        d.activities
          .filter((a) => a.isLocked)
          .map((a) => [d.dayNumber, a.id, a.time, a.durationMinutes, a.title, a.place?.id]),
      );
    for (const instruction of ['Make it more relaxed', 'Replace everything with something else']) {
      const refined = await refine({ itinerary: locked, instruction }, { deps });
      expect(frozen(refined.itinerary), instruction).toEqual(frozen(locked));
      expect(ItinerarySchema.safeParse(refined.itinerary).success).toBe(true);
    }
  });
});

describe('pace', () => {
  it('gives a packed trip more to do than a relaxed one', async () => {
    const stops = async (pace: Pace) =>
      stopsOf((await plan({ durationDays: 3, preferences: { pace } })).itinerary).length;
    expect(await stops('packed')).toBeGreaterThan(await stops('relaxed'));
  });
});
