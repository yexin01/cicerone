import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TripInputSchema } from '../../../shared/schemas.ts';
import { createDefaultProfile } from '../../../shared/profile.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { resetDataLayer } from '../../test/msw/server.ts';
import { timeOptions } from '../profile/options.ts';
import { parseAmount } from './amount.ts';
import { flexibleStart, formatStay, upcomingMonths } from './dates.ts';
import { loadDraft, saveDraft } from './draft.ts';
import { bookingFill } from './form/booking.ts';
import {
  effective,
  emptyDraft,
  MAX_MUST_SEES,
  mustSees,
  TEXT_LIMITS,
  toTripInput,
  validate,
  type PlannerDraft,
} from './model.ts';
import { CAPS } from '../../../server/agent/planner/limits.ts';
import { mustVisitNames } from '../../../server/agent/planner/context.ts';
import { startFromDescription, startFromIdea } from './prefill.ts';
import { MAX_PLACES_PER_PLAN } from './savedPlaces.ts';

beforeEach(resetDataLayer);

const TODAY = '2026-05-01';
const profile = createDefaultProfile();

const draftOf = (patch: Partial<PlannerDraft>): PlannerDraft => ({
  ...emptyDraft(),
  destination: { name: 'Lisbon' },
  ...patch,
});

const problems = (draft: PlannerDraft) => validate(draft, effective(draft, profile, TODAY), TODAY);
const request = (draft: PlannerDraft) =>
  TripInputSchema.parse(toTripInput(draft, effective(draft, profile, TODAY)));

describe('parseAmount', () => {
  it.each([
    ['1200', 1200],
    ['1,200', 1200],
    ['1.200', 1200],
    ['1 200', 1200],
    ['12,50', 12.5],
    ['1.234,56', 1234.56],
    ['1,234.56', 1234.56],
  ])('reads %s', (text, amount) => {
    expect(parseAmount(text)).toBe(amount);
  });

  it.each(['', '0', '-5', '€500', '500 euros', '1,20,0', '1e9', '9999999999'])('refuses "%s"', (text) => {
    expect(parseAmount(text)).toBeNull();
  });
});

describe('must-sees', () => {
  it.each([
    '',
    'Pantheon',
    'Pantheon, Galleria Borghese\nTrastevere; Pantheon',
    '• Pantheon • pantheon | Forum,, ,',
    '1. Pantheon\n2. Forum\n- Trastevere\n* Aventine',
  ])('are told apart the way the planner does: %j', (text) => {
    expect(mustSees(text)).toHaveLength(mustVisitNames(text).length);
  });

  it('are counted up to what one plan takes', () => {
    expect(MAX_MUST_SEES).toBe(CAPS.mustVisit);
    expect(MAX_PLACES_PER_PLAN).toBe(CAPS.wishlistPlaces);
  });
});

describe('calendar', () => {
  it('lists this month and the eleven after it', () => {
    const months = upcomingMonths('2026-11-30');
    expect(months).toHaveLength(12);
    expect(months.slice(0, 3)).toEqual(['2026-11', '2026-12', '2027-01']);
  });

  it('starts a rough month on a Saturday that can still be booked', () => {
    expect(flexibleStart('2027-05', TODAY)).toBe('2027-05-08');
    // this month: at least a week away
    expect(flexibleStart('2026-05', '2026-05-05')).toBe('2026-05-16');
    expect(flexibleStart('2026-05', '2026-05-30')).toBe('2026-05-31');
    expect(flexibleStart('2026-04', TODAY)).toBeNull();
  });

  it('does not shift a day in any time zone', () => {
    vi.stubEnv('TZ', 'Pacific/Kiritimati');
    expect(formatStay('2026-05-04', 1, 'en-US')).toBe('Mon, May 4, 2026');
    vi.stubEnv('TZ', 'Pacific/Pago_Pago');
    expect(formatStay('2026-05-04', 1, 'en-US')).toBe('Mon, May 4, 2026');
    vi.unstubAllEnvs();
  });
});

describe('the request', () => {
  it('is valid for a form with only a destination', () => {
    expect(request(draftOf({}))).toMatchObject({
      destination: 'Lisbon',
      startDate: '2026-05-15',
      durationDays: 3,
      travelers: 2,
      currency: 'EUR',
    });
  });

  it('is valid for a form with everything filled in', () => {
    const draft = draftOf({
      startDate: '2026-06-01',
      days: 5,
      travelers: 4,
      budget: '2.500',
      currency: 'CHF',
      overrides: {
        companions: 'family',
        kidsAges: '4, 9',
        pace: 'relaxed',
        dietary: ['vegetarian'],
        dayStart: '10:00',
        dayEnd: '20:00',
      },
      arrival: { type: 'train', location: 'Santa Apolónia', time: '14:05', reference: 'IC 520' },
      stay: { booked: true, name: 'Casa do Largo', address: 'Alfama' },
      mustSee: 'Belém Tower',
      notes: 'Our anniversary',
    });
    expect(problems(draft)).toEqual({});
    expect(request(draft)).toMatchObject({
      durationDays: 5,
      travelers: 4,
      budgetAmount: 2500,
      currency: 'CHF',
      mustVisit: 'Belém Tower',
      notes: 'Our anniversary',
      preferences: { companions: 'family', kidsAges: [4, 9], pace: 'relaxed', dayStart: '10:00' },
      logistics: {
        arrival: { type: 'train', location: 'Santa Apolónia', time: '14:05', reference: 'IC 520' },
        accommodation: { name: 'Casa do Largo', address: 'Alfama' },
      },
    });
  });

  it('never assumes a budget, and takes the home currency from the profile', () => {
    expect(request(draftOf({})).budgetAmount).toBeUndefined();
    const value = effective(draftOf({}), { ...profile, homeCurrency: 'JPY' }, TODAY);
    expect(value.currency).toBe('JPY');
  });

  it('says that the dates of a rough month are flexible', () => {
    const input = request(draftOf({ dateMode: 'month', month: '2026-09' }));
    expect(input.startDate).toBe('2026-09-12');
    expect(input.notes).toMatch(/flexible/i);
  });

  it.each([
    [{ destination: { name: '  ' } }, 'destination'],
    [{ startDate: '2026-04-01' }, 'startDate'],
    [{ startDate: '2035-01-01' }, 'startDate'],
    [{ dateMode: 'month' as const, month: '' }, 'month'],
    [{ budget: 'lots' }, 'budget'],
    [{ overrides: { companions: 'family' as const, kidsAges: 'four' } }, 'kidsAges'],
    [{ travelers: 1, overrides: { companions: 'family' as const, kidsAges: '4, 9' } }, 'kidsAges'],
    [{ overrides: { dayStart: '12:00', dayEnd: '11:00' } }, 'dayEnd'],
  ])('refuses %o', (patch, field) => {
    expect(Object.keys(problems(draftOf(patch)))).toContain(field);
  });

  it.each([
    [{ destination: { name: 'x'.repeat(TEXT_LIMITS.destination + 1) } }, 'destination'],
    [{ destination: { name: 'https://maps.app.goo.gl/abc' } }, 'destination'],
    [{ mustSee: 'x'.repeat(TEXT_LIMITS.mustSee + 1) }, 'mustSee'],
    [{ notes: 'x'.repeat(TEXT_LIMITS.notes + 1) }, 'notes'],
  ])('refuses what would be cut off or misread: %o', (patch, field) => {
    expect(Object.keys(problems(draftOf(patch)))).toEqual([field]);
  });

  it('sends everything the form accepted, with the word about flexible dates', () => {
    const draft = draftOf({
      destination: { name: 'd'.repeat(TEXT_LIMITS.destination) },
      mustSee: 'm'.repeat(TEXT_LIMITS.mustSee),
      notes: 'n'.repeat(TEXT_LIMITS.notes),
      dateMode: 'month',
      month: '2026-09',
    });
    expect(problems(draft)).toEqual({});
    const sent = request(draft);
    expect(sent.destination).toBe(draft.destination.name);
    expect(sent.mustVisit).toBe(draft.mustSee);
    expect(sent.notes).toBe(`${draft.notes}\n\nThe dates are flexible: any time in September 2026 works.`);
  });

  it('never leaves half of a character behind', () => {
    const name = `${'x'.repeat(199)}🏨`;
    const sent = request(draftOf({ stay: { booked: true, name, address: '' } }));
    expect(sent.logistics.accommodation.name).toBe('x'.repeat(199));
  });

  it.each([
    ['09:00', '00:00'],
    ['10:00', '01:30'],
    ['23:00', '04:59'],
  ])('takes a day from %s to %s as one that ends in the night', (dayStart, dayEnd) => {
    expect(problems(draftOf({ overrides: { dayStart, dayEnd } }))).toEqual({});
  });

  it.each([
    ['09:00', '09:00'],
    ['09:00', '08:00'],
    ['03:00', '03:00'],
    ['12:00', '05:00'],
  ])('does not take a day from %s to %s for one that ends in the night', (dayStart, dayEnd) => {
    expect(Object.keys(problems(draftOf({ overrides: { dayStart, dayEnd } })))).toEqual(['dayEnd']);
  });

  it('accepts every end of the day that the profile offers', () => {
    for (const { value } of timeOptions('17:00', '00:00', undefined)) {
      const late = { ...profile, preferences: { dayStart: '09:30', dayEnd: value } };
      const draft = draftOf({});
      expect(validate(draft, effective(draft, late, TODAY), TODAY)).toEqual({});
    }
  });

  it('allows a trip that started yesterday', () => {
    expect(problems(draftOf({ startDate: '2026-04-30' }))).toEqual({});
  });
});

describe('from a description', () => {
  it('fills what was said and asks only what is still needed', () => {
    startFromDescription(
      {
        draft: {
          destination: 'Lisbon',
          startDate: '2027-05-10',
          durationDays: 5,
          interests: ['food'],
          preferences: { companions: 'family', avoid: ['queues'] },
        },
        missing: ['travelers', 'budget'],
        questions: ['How many of you are going?'],
      },
      '5 days in Lisbon in May with two kids',
    );
    expect(loadDraft()).toMatchObject({
      destination: { name: 'Lisbon' },
      dateMode: 'month',
      month: '2027-05',
      days: 5,
      overrides: { companions: 'family', interests: ['food'], avoid: ['queues'] },
      intake: { source: 'describe', open: [{ field: 'travelers', question: 'How many of you are going?' }] },
    });
  });

  it.each(['Lisbon on May 10 for 5 days', 'Lisbon from 10/05', 'Lisbon next weekend'])(
    'keeps the day for "%s"',
    (text) => {
      startFromDescription(
        { draft: { destination: 'Lisbon', startDate: '2027-05-10' }, missing: [], questions: [] },
        text,
      );
      expect(loadDraft()).toMatchObject({ dateMode: 'exact', startDate: '2027-05-10' });
    },
  );

  it('adds to what the profile asks for and never drops it', () => {
    useProfileStore.getState().updateProfile({ preferences: { dietary: ['gluten_free'] } });
    startFromDescription(
      { draft: { preferences: { dietary: ['vegan'] } }, missing: [], questions: [] },
      'vegan food',
    );
    expect(loadDraft().overrides.dietary).toEqual(['gluten_free', 'vegan']);
  });

  it('keeps the earlier details at hand', () => {
    saveDraft(draftOf({ notes: 'keep me' }));
    startFromDescription({ draft: { destination: 'Porto' }, missing: [], questions: [] }, 'Porto');
    expect(loadDraft().intake?.replaced).toMatchObject({
      destination: { name: 'Lisbon' },
      notes: 'keep me',
    });
  });
});

describe('from an idea', () => {
  const idea = { destination: 'Porto', country: 'Portugal', tagline: '', why: '', bestFor: [] };

  it('carries the choice into the form, and a budget only if one was given', () => {
    startFromIdea(idea, { days: 4, month: '2026-09', budget: '', currency: 'EUR', wanted: 'Sea and sun' });
    expect(loadDraft()).toMatchObject({
      destination: { name: 'Porto, Portugal' },
      days: 4,
      dateMode: 'month',
      month: '2026-09',
      budget: '',
      notes: 'Looking for: Sea and sun',
    });
    expect(loadDraft().currency).toBeUndefined();
  });
});

describe('the stored draft', () => {
  it('keeps only the id of a Google place', () => {
    const place = { provider: 'google' as const, id: 'ChIJ1', name: 'Their name', address: 'Their street' };
    saveDraft(
      draftOf({
        destination: { name: 'Lisbon', ref: { ...place }, location: { lat: 38.7, lng: -9.1 } },
        stay: { booked: true, name: 'Casa', address: '', place, coordinates: { lat: 1, lng: 2 } },
      }),
    );
    const stored = loadDraft();
    expect(stored.destination.ref).toEqual({ provider: 'google', id: 'ChIJ1' });
    expect(stored.destination.location).toBeUndefined();
    expect(stored.stay.place).toEqual({ provider: 'google', id: 'ChIJ1' });
    expect(stored.stay.coordinates).toBeUndefined();
    expect(localStorage.getItem('cicerone.planner.v1')).not.toMatch(/Their/);
  });
});

describe('from a booking', () => {
  const found = {
    logistics: {
      arrival: { type: 'flight' as const, location: 'LIS', time: '10:40' },
      accommodation: { name: 'Casa do Largo' },
    },
    destination: 'Lisbon',
    startDate: '2026-06-03',
    endDate: '2026-06-06',
    travelers: 3,
    kind: 'flight' as const,
    found: [],
  };

  it('fills the flights, the stay and the gaps', () => {
    const fill = bookingFill(emptyDraft(), found);
    expect(fill.patch).toMatchObject({
      arrival: { location: 'LIS', time: '10:40' },
      stay: { booked: true, name: 'Casa do Largo' },
      dateMode: 'exact',
      startDate: '2026-06-03',
      days: 4,
      destination: { name: 'Lisbon' },
      travelers: 3,
    });
    expect(fill.keptDates).toBeUndefined();
  });

  it('leaves the dates the traveler chose and says so', () => {
    const fill = bookingFill(draftOf({ startDate: '2026-07-01', travelers: 2 }), found);
    expect(fill.patch.startDate).toBeUndefined();
    expect(fill.patch.travelers).toBeUndefined();
    expect(fill.keptDates).toMatch(/stays as you set it/);
  });
});
