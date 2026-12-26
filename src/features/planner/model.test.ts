import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TripInputSchema, type TravelPreferences } from '../../../shared/schemas.ts';
import { createDefaultProfile } from '../../../shared/profile.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { addDays } from '../../../shared/engine/time.ts';
import { resetDataLayer } from '../../test/msw/server.ts';
import { timeOptions } from '../profile/options.ts';
import { parseAmount } from './amount.ts';
import { flexibleStart, formatStay, upcomingMonths } from './dates.ts';
import { loadDraft, saveDraft } from './draft.ts';
import { bookingFill } from './form/booking.ts';
import {
  chooseCompanions,
  chooseTravelers,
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
import { namesOnlyAMonth, startFromDescription, startFromIdea } from './prefill.ts';
import { MAX_PLACES_PER_PLAN } from './savedPlaces.ts';
import { staySummary } from './summary.ts';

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
    ['1’250.50', 1250.5],
    ['1.234.567,8', 1234567.8],
    // from a Japanese keyboard
    ['１２００', 1200],
    ['1000000000', 1_000_000_000],
  ])('reads %s', (text, amount) => {
    expect(parseAmount(text)).toBe(amount);
  });

  it.each([
    ...['', '0', '-5', '€500', '500 euros', '1,20,0', '1e9', '9999999999', '1000000001'],
    // neither five hundred nor half a euro for certain
    ...['0.500', '0,500', '1234,567', '1.234.56', '1,234.567.890', '12.', '.5', '1..2', '٣٠٠'],
  ])('refuses "%s"', (text) => {
    expect(parseAmount(text)).toBeNull();
  });

  it('says how to write what it cannot read', () => {
    expect(problems(draftOf({ budget: '1,20,0' })).budget).toMatch(/such as 1200/);
    expect(problems(draftOf({ budget: '-5' })).budget).toMatch(/such as 1200/);
    expect(problems(draftOf({ budget: '€500' })).budget).toMatch(/pick the currency/);
  });
});

describe('who is going and how many', () => {
  const usually = (preferences: TravelPreferences) => ({ ...profile, preferences });
  const read = (patch: Partial<PlannerDraft>, usual: TravelPreferences = {}) => {
    const who = usually(usual);
    const { travelers, preferences } = effective(draftOf(patch), who, TODAY);
    const { companions, kidsAges } = preferences;
    return { travelers, companions, kidsAges };
  };

  it('starts from how the traveler usually travels', () => {
    expect(read({}, { companions: 'solo' })).toMatchObject({ travelers: 1, companions: 'solo' });
    expect(read({}, { companions: 'couple' })).toMatchObject({ travelers: 2, companions: 'couple' });
    expect(read({}, { companions: 'family', kidsAges: [4, 9] })).toEqual({
      travelers: 4,
      companions: 'family',
      kidsAges: [4, 9],
    });
    // children on the profile are said, not only counted
    expect(read({}, { kidsAges: [4] })).toEqual({ travelers: 3, companions: 'family', kidsAges: [4] });
  });

  it.each<[TravelPreferences, number]>([
    [{ companions: 'solo' }, 3],
    [{ companions: 'couple' }, 1],
    [{ companions: 'couple' }, 4],
    [{ companions: 'friends' }, 1],
    [{ companions: 'group' }, 1],
    [{ companions: 'family', kidsAges: [4, 9] }, 1],
    [{ companions: 'family', kidsAges: [4, 9] }, 2],
    [{ kidsAges: [4, 9] }, 2],
  ])('does not say %o of a trip for %i', (usual, travelers) => {
    expect(read({ travelers }, usual)).toEqual({ travelers });
    expect(
      validate(draftOf({ travelers }), effective(draftOf({ travelers }), usually(usual), TODAY), TODAY),
    ).toEqual({});
  });

  it('lets the count follow who is going, and the other way round, whichever was said last', () => {
    const choose = (draft: PlannerDraft, patch: Partial<PlannerDraft>) => ({ ...draft, ...patch });
    const usual = usually({ companions: 'couple' });
    const said = (draft: PlannerDraft) => {
      const { travelers, preferences } = effective(draft, usual, TODAY);
      return [travelers, preferences.companions];
    };
    let draft = choose(draftOf({}), chooseTravelers(draftOf({}), 3));
    expect(said(draft)).toEqual([3, undefined]);
    draft = choose(draft, chooseCompanions(draft, usual, 'solo'));
    expect(said(draft)).toEqual([1, 'solo']);
    draft = choose(draft, chooseTravelers(draft, 2));
    expect(said(draft)).toEqual([2, 'couple']);
    draft = choose(draft, chooseTravelers(draft, 5));
    draft = choose(draft, chooseCompanions(draft, usual, 'friends'));
    expect(said(draft)).toEqual([5, 'friends']);
    // back to the profile, which says two
    draft = choose(draft, chooseCompanions(draft, usual, undefined));
    expect(said(draft)).toEqual([2, 'couple']);
    // a child's age that was typed before the children stayed at home
    draft = choose(draft, chooseCompanions(draft, usual, 'family'));
    draft = choose(draft, { overrides: { ...draft.overrides, kidsAges: '4' } });
    draft = choose(draft, chooseCompanions(draft, usual, 'couple'));
    draft = choose(draft, chooseTravelers(draft, 5));
    expect(said(draft)).toEqual([5, undefined]);
  });

  it('never drops children typed for this trip in silence', () => {
    const draft = draftOf({ travelers: 2, overrides: { companions: 'family', kidsAges: '4, 9' } });
    expect(Object.keys(problems(draft))).toEqual(['kidsAges']);
    expect(chooseTravelers(draft, 1)).toEqual({ travelers: 1 });
  });

  it('keeps a description from contradicting itself or the profile', () => {
    useProfileStore.getState().updateProfile({ preferences: { companions: 'solo' } });
    const described = (travelers: number, companions?: 'couple') => {
      startFromDescription(
        { draft: { travelers, preferences: { companions } }, missing: [], questions: [] },
        'x',
      );
      const { preferences, ...value } = effective(loadDraft(), useProfileStore.getState().profile, TODAY);
      return [value.travelers, preferences.companions];
    };
    expect(described(3)).toEqual([3, undefined]);
    expect(described(3, 'couple')).toEqual([3, undefined]);
    expect(described(2, 'couple')).toEqual([2, 'couple']);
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

  it.each([
    // the second Saturday would end in June: the first one does not
    ['2027-05', TODAY, 25, '2027-05-01'],
    // no Saturday leaves room for a whole month: from its first day
    ['2027-06', TODAY, 30, '2027-06-01'],
    // this month: what is left of it from a week on
    ['2026-05', '2026-05-10', 10, '2026-05-17'],
    // longer than what is left, so as much of it as can be had
    ['2026-05', '2026-05-20', 14, '2026-05-27'],
    ['2027-02', TODAY, 30, '2027-02-01'],
  ])('keeps a trip inside %s when it fits, seen from %s for %i days', (month, today, days, start) => {
    expect(flexibleStart(month, today, days)).toBe(start);
    expect(effective(draftOf({ dateMode: 'month', month, days }), profile, today).startDate).toBe(start);
  });

  it.each(['', '2027-13', '0020-05', '9999-12'])('has no first day for the month "%s"', (month) => {
    expect(flexibleStart(month, TODAY, 3)).toBeNull();
  });

  it('finds a start for any month, length and day it is asked on', () => {
    for (let today = '2027-01-28'; today < '2028-03-02'; today = addDays(today, 5)) {
      for (const month of upcomingMonths(today)) {
        const last = addDays(`${upcomingMonths(`${month}-01`)[1]}-01`, -1);
        for (const days of [1, 3, 7, 14, 28, 30]) {
          const start = flexibleStart(month, today, days);
          if (start === null) {
            expect(last <= today).toBe(true);
            continue;
          }
          expect(start.slice(0, 7)).toBe(month);
          expect(start > today).toBe(true);
          const first = `${month}-01` > addDays(today, 7) ? `${month}-01` : addDays(today, 7);
          const fits = addDays(first, days - 1) <= last;
          if (fits) expect(addDays(start, days - 1) <= last).toBe(true);
        }
      }
    }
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

  it.each([
    'Rome in May, budget 1.200 euros',
    'Rome in May, 12.50 a meal at most',
    'Rome in May, a 4.5 star hotel',
    'Rome in May, near places open 24/7',
    'Rome in May 4 friends',
    'Rome in May 2 children and us',
    'Rome in May 2027',
    'Rome in May 1,500 euros',
    'Rome in May 3-5 days',
    'Rome in Oct for 5 days',
    'Rome for a long weekend in May',
    'Rome in May for our 10th anniversary',
    'Rome in May, a 12th century church and the 5th district',
  ])('takes no day out of "%s"', (text) => {
    expect(namesOnlyAMonth(text)).toBe(true);
  });

  it.each([
    'Rome in May, from the 3rd',
    'Rome in May, 3/5 to 8/5',
    'Rome in May, 3.5. to 8.5.',
    'Rome this summer, 12.07.2027',
    'Rome in May (2027-05-03)',
    'Rome in early May, 3 May if possible',
    'Rome in May 3-8',
    'Rome in May 3 to 8',
    'Rome in May, the last weekend',
    'Rome in Oct, from Oct 5',
    // the parser's day is nearer to this than any day of the month
    'Rome in late May',
    'Rome at the end of May',
  ])('finds the day in "%s"', (text) => {
    expect(namesOnlyAMonth(text)).toBe(false);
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

describe('what a description replaces', () => {
  const describe_ = (destination: string) =>
    startFromDescription({ draft: { destination }, missing: [], questions: [] }, destination);
  const kept = () => loadDraft().intake?.replaced;

  it.each<[string, Partial<PlannerDraft>]>([
    ['the length', { days: 9 }],
    ['the head count', { travelers: 4 }],
    ['the currency', { currency: 'JPY' }],
    ['the month', { dateMode: 'month', month: '2027-05' }],
    ['the address of the stay', { stay: { booked: true, name: '', address: 'Rua Augusta 1' } }],
    ['a booking code', { arrival: { type: 'flight', location: '', time: '', reference: 'ABC123' } }],
  ])('keeps %s at hand when that is all there was', (_, patch) => {
    saveDraft({ ...emptyDraft(), ...patch });
    describe_('Porto');
    expect(kept()).toMatchObject(patch);
  });

  it('is nothing when the form was as it came', () => {
    saveDraft({ ...emptyDraft(), notes: ' ', revision: 7 });
    describe_('Porto');
    expect(kept()).toBeUndefined();
  });

  it('is still what was typed by hand after a second try', () => {
    saveDraft(draftOf({ notes: 'keep me', revision: 3 }));
    describe_('Porto');
    describe_('Porto and the Douro');
    expect(loadDraft().destination.name).toBe('Porto and the Douro');
    expect(kept()).toMatchObject({ destination: { name: 'Lisbon' }, notes: 'keep me' });
  });

  it('is the description before once something was changed in it', () => {
    saveDraft(draftOf({ notes: 'keep me', revision: 3 }));
    describe_('Porto');
    const described = loadDraft();
    saveDraft({ ...described, days: 8, revision: described.revision + 1 });
    describe_('Braga');
    expect(kept()).toMatchObject({ destination: { name: 'Porto' }, days: 8 });
  });
});

describe('the summary of a section', () => {
  it('shows a stay of which only the address is known', () => {
    const stay = { booked: true, name: '', address: 'Rua Augusta 1' };
    expect(staySummary(draftOf({ stay }))).toBe('Rua Augusta 1');
    expect(staySummary(draftOf({ stay: { ...stay, name: 'Casa' } }))).toBe('Casa');
    expect(staySummary(draftOf({ stay: { ...stay, booked: false } }))).toBe('Not booked yet');
  });
});

describe('from an idea', () => {
  const idea = { destination: 'Porto', country: 'Portugal', tagline: '', why: '', bestFor: [] };

  it('carries the choice into the form, and a budget only if one was given', () => {
    startFromIdea(idea, { days: 4, month: '2026-09', budget: '', wanted: 'Sea and sun' });
    expect(loadDraft()).toMatchObject({
      destination: { name: 'Porto, Portugal' },
      days: 4,
      dateMode: 'month',
      month: '2026-09',
      budget: '',
      notes: 'Looking for: Sea and sun',
    });
    expect(loadDraft().currency).toBeUndefined();
    startFromIdea(idea, { days: 4, month: '', budget: ' 900 ', currency: 'MXN', wanted: '' });
    expect(loadDraft()).toMatchObject({ budget: '900', currency: 'MXN', dateMode: 'exact', notes: '' });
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
