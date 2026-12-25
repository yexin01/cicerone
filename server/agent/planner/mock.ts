/** Canned planner behaviour for demo mode: simple rules over the candidates the pipeline collected. */
import { findCityInText } from '../../providers/geocoding/cities.ts';
import type { MockHandlers } from '../../providers/llm/mock.ts';
import { isOpenAt } from '../../providers/places/demoHours.ts';
import { haversineMeters } from '../../providers/routing/estimate.ts';
import type { ActivityType, LatLng, OpeningHours } from '../../../shared/schemas.ts';
import { addDays } from '../../lib/dates.ts';
import { readPayload } from '../payload.ts';

interface Candidate {
  name: string;
  type?: string;
  location?: LatLng;
  priceLevel?: number;
  blurb?: string;
  openingHours?: OpeningHours;
}

interface DraftPayload {
  destination: string;
  currency: string;
  preferences: { pace?: 'relaxed' | 'balanced' | 'packed' };
  days: { date: string; weekday: number }[];
  candidates: Candidate[];
  mustVisit: string[];
}

type Slot = [time: string, kind: 'sight' | 'food', minutes: number];

const SLOTS: Record<'relaxed' | 'balanced' | 'packed', Slot[]> = {
  relaxed: [
    ['10:00', 'sight', 120],
    ['13:00', 'food', 75],
    ['15:30', 'sight', 120],
  ],
  balanced: [
    ['09:30', 'sight', 120],
    ['12:30', 'food', 75],
    ['14:30', 'sight', 135],
    ['19:30', 'food', 90],
  ],
  packed: [
    ['09:00', 'sight', 105],
    ['11:00', 'sight', 75],
    ['12:45', 'food', 60],
    ['14:15', 'sight', 120],
    ['19:30', 'food', 90],
  ],
};

const FOOD_TYPES = ['restaurant', 'cafe', 'market'];
const MEAL_TYPES = ['restaurant', 'market'];
const PER_EUR: Record<string, number> = { USD: 1.1, GBP: 0.85, JPY: 160, CHF: 0.95 };

function activityType(type: string | undefined): ActivityType {
  if (FOOD_TYPES.includes(type ?? '')) return 'food';
  if (type === 'park' || type === 'viewpoint') return 'nature';
  if (type === 'shopping') return 'shopping';
  if (type === 'bar') return 'nightlife';
  return 'culture';
}

function draft(payload: Partial<DraftPayload>) {
  const { destination = 'your destination', candidates = [], currency = 'EUR' } = payload;
  const rate = PER_EUR[currency] ?? 1;
  const slots = SLOTS[payload.preferences?.pace ?? 'balanced'] ?? SLOTS.balanced;
  const used = new Set<string>();
  const musts = (payload.mustVisit ?? []).map((name) => name.toLowerCase());
  const isMust = (c: Candidate) => musts.some((name) => c.name.toLowerCase().includes(name));

  const days = (payload.days ?? []).map(({ weekday }, dayIndex) => {
    let here: LatLng | undefined;
    const highlights: string[] = [];
    const stops = slots.map(([time, kind, durationMinutes]) => {
      const minutes = Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
      const open = candidates.filter(
        (c) =>
          !used.has(c.name) &&
          FOOD_TYPES.includes(c.type ?? '') === (kind === 'food') &&
          (!c.openingHours || isOpenAt(c.openingHours, weekday, minutes)),
      );
      // the day starts with the best-ranked sight, then stays close by
      const from = here;
      // a café or gelato counter is a poor lunch or dinner
      const rank = (c: Candidate) =>
        (isMust(c) ? -1_000_000 : 0) +
        (kind === 'food' && !MEAL_TYPES.includes(c.type ?? '') ? 100_000 : 0) +
        (from && c.location ? haversineMeters(from, c.location) : 0);
      const pick = [...open].sort((a, b) => rank(a) - rank(b))[0];
      if (!pick) {
        return {
          name: kind === 'food' ? 'A meal nearby' : 'Free time to explore',
          type: 'custom' as const,
          time,
          durationMinutes,
          description: kind === 'food' ? 'Pick somewhere that looks good.' : 'Wander without a plan.',
          costPerPerson: kind === 'food' ? Math.round(18 * rate) : 0,
        };
      }
      used.add(pick.name);
      here = pick.location ?? here;
      if (kind === 'sight') highlights.push(pick.name);
      const prices = kind === 'food' ? [8, 12, 28, 55, 90] : [0, 6, 16, 28, 45];
      return {
        name: pick.name,
        type: activityType(pick.type),
        time,
        durationMinutes,
        description: pick.blurb ?? '',
        costPerPerson: Math.round((prices[pick.priceLevel ?? 0] ?? 0) * rate),
      };
    });
    return {
      title: highlights.slice(0, 2).join(' and ') || `Day ${dayIndex + 1} in ${destination}`,
      stops,
    };
  });

  return {
    title: `${days.length} ${days.length === 1 ? 'day' : 'days'} in ${destination}`,
    summary: `A demo plan for ${destination} that mixes well-known sights with good places to eat.`,
    days,
  };
}

interface RefinePayload {
  instruction: string;
  replaceable: { id: string; title: string; type: ActivityType }[];
  candidates: { name: string; type?: string }[];
}

function refinement({ instruction = '', replaceable = [], candidates = [] }: Partial<RefinePayload>) {
  const wantsFood = /food|eat|restaurant|dinner|lunch|coffee/i.test(instruction);
  const target = (wantsFood && replaceable.findLast((a) => a.type === 'food')) || replaceable.at(-1);
  const food = wantsFood || target?.type === 'food';
  const pick = candidates.find((c) => FOOD_TYPES.includes(c.type ?? '') === food) ?? candidates[0];
  return {
    replaceActivityId: target?.id ?? '',
    replacementName: pick?.name ?? '',
    changeSummary:
      target && pick ? `Swapped ${target.title} for ${pick.name}.` : 'Nothing on this day could change.',
  };
}

const KEYWORDS: [RegExp, string][] = [
  [/food|eat|dining|restaurant/i, 'food'],
  [/\bart\b|museum|galler/i, 'art'],
  [/history|historic|ancient|culture/i, 'history'],
  [/nature|hik|park|outdoor/i, 'nature'],
  [/nightlife|bars?\b|club/i, 'nightlife'],
  [/shop/i, 'shopping'],
  [/coffee|caf/i, 'coffee'],
  [/architect/i, 'architecture'],
  [/music|concert|fado|jazz/i, 'music'],
  [/photo/i, 'photography'],
];

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

function startDate(text: string, today: string): string | undefined {
  const iso = /\b\d{4}-\d{2}-\d{2}\b/.exec(text)?.[0];
  if (iso) return iso;
  // "may" is only a month when it follows a preposition
  const named = new RegExp(`\\b(?:in|during|next|early|late|mid)\\s+(${MONTHS.join('|')})\\b`, 'i').exec(
    text,
  );
  if (!named?.[1]) return undefined;
  const month = MONTHS.indexOf(named[1].toLowerCase()) + 1;
  const current = Number(today.slice(5, 7));
  if (month === current) return addDays(today, 7);
  const year = Number(today.slice(0, 4)) + (month < current ? 1 : 0);
  return `${year}-${String(month).padStart(2, '0')}-10`;
}

function parseRequest(text: string, today: string) {
  const named = /\b(?:in|to|visit(?:ing)?)\s+(\p{Lu}[\p{L}'-]+(?:\s\p{Lu}[\p{L}'-]+)*)/u.exec(text)?.[1];
  const destination =
    findCityInText(text)?.name ?? (named && !MONTHS.includes(named.toLowerCase()) ? named : undefined);
  const days = /(\d+)[\s-]*(?:day|night)/i.exec(text)?.[1];
  const durationDays = days
    ? Math.min(30, Math.max(1, Number(days)))
    : /\bweekend\b/i.test(text)
      ? 3
      : /\ba week\b/i.test(text)
        ? 7
        : undefined;
  const people = /(\d+)\s*(?:people|persons|adults|travell?ers|of us)/i.exec(text)?.[1];
  let travelers = people ? Math.min(50, Math.max(1, Number(people))) : undefined;
  if (travelers === undefined && /partner|wife|husband|couple|girlfriend|boyfriend/i.test(text))
    travelers = 2;
  if (travelers === undefined && /\b(solo|alone|by myself)\b/i.test(text)) travelers = 1;
  const money = /([€$£])\s?(\d[\d,]*)/.exec(text);
  const currency = money?.[1] && { '€': 'EUR', $: 'USD', '£': 'GBP' }[money[1]];

  return {
    destination,
    startDate: startDate(text, today),
    durationDays,
    travelers,
    interests: KEYWORDS.filter(([pattern]) => pattern.test(text)).map(([, id]) => id),
    budgetAmount: money?.[2] ? Number(money[2].replaceAll(',', '')) : undefined,
    currency: currency || undefined,
    notes: text.slice(0, 2000),
  };
}

export const mockHandlers: MockHandlers = {
  object: {
    'planner.draft': (ctx) => draft(readPayload<DraftPayload>(ctx)),
    'planner.refine': (ctx) => refinement(readPayload<RefinePayload>(ctx)),
    'planner.alternatives': (ctx) => {
      const {
        destination = '',
        type,
        hint,
      } = readPayload<{
        destination: string;
        type: ActivityType;
        hint?: string;
      }>(ctx);
      const kinds =
        type === 'food' ? ['restaurants', 'coffee', 'markets'] : ['things to do', 'viewpoints', 'museums'];
      return {
        options: kinds.map((kind) => ({
          query: `${kind} in ${destination}`,
          reason: hint ? `A nearby option, keeping "${hint}" in mind.` : 'A well-rated option nearby.',
        })),
      };
    },
    'planner.parse': (ctx) => {
      const { text = '', today = '2027-03-01' } = readPayload<{ text: string; today: string }>(ctx);
      return parseRequest(text, today);
    },
  },
};
