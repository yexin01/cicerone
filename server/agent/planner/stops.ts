/**
 * From a model's proposal to an activity. The proposal contributes only words and estimates; the
 * place, coordinates and links come from the places provider and code.
 */
import { activityMapsUrl, isSafeHttpUrl } from '../../../shared/links.ts';
import {
  EARLIEST_EVENING,
  EVENING_TAG,
  formatTime,
  normalizeTime,
  parseTime,
} from '../../../shared/engine/index.ts';
import type { Activity, ActivityWarning, Itinerary } from '../../../shared/schemas.ts';
import { STOP_TYPES, type DraftStop, type StopType } from './llmSchemas.ts';
import { placeRef, type Resolution } from './resolve.ts';
import { cleanList, cleanName, cleanProse, cleanTags, fold } from './text.ts';

export interface Proposal {
  name: string;
  query: string;
  localName?: string;
  type: StopType;
  /** Minutes of the day the model had in mind. */
  start?: number;
  durationMinutes: number;
  indoor: boolean;
  mustBook: boolean;
  why: string;
  description: string;
  tags: string[];
  tips: string[];
  /** Estimate for the whole party, in the trip currency: 0 is free, and left out is not known. */
  cost?: number;
  priceNote: string;
}

const MAX_COST = 10_000_000;

const money = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(Math.min(value, MAX_COST) * 100) / 100
    : undefined;

const duration = (value: unknown, type: StopType) => {
  const fallback = type === 'food' ? 75 : 90;
  const minutes = typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
  return Math.min(480, Math.max(20, Math.round(minutes / 5) * 5));
};

/** `undefined` when there is no name to look for. */
export function toProposal(stop: Partial<DraftStop>, city: string): Proposal | undefined {
  const name = cleanName(stop.name);
  if (!name) return undefined;
  const type: StopType = STOP_TYPES.includes(stop.type as StopType) ? (stop.type as StopType) : 'culture';
  const query = cleanName(stop.placeQuery, 160);
  const time = stop.startTime ? normalizeTime(stop.startTime) : null;
  return {
    name,
    query: query || [name, stop.area ? cleanName(stop.area, 60) : '', city].filter(Boolean).join(', '),
    localName: cleanName(stop.localName) || undefined,
    type,
    start: time ? parseTime(time) : undefined,
    durationMinutes: duration(stop.durationMinutes, type),
    indoor: stop.indoor ?? true,
    mustBook: stop.mustBook ?? false,
    why: cleanProse(stop.why, 300),
    description: cleanProse(stop.description, 500),
    tags: cleanTags(stop.tags, 6),
    tips: cleanList(stop.tips, 3, 200),
    cost: money(stop.estimatedCost),
    priceNote: cleanProse(stop.priceNote, 160),
  };
}

export interface PlanMoney {
  travelers: number;
  currency: string;
}

/** What a stop costs, as far as it is known: no price is not the same as free. */
export function priceOf(
  { cost, priceNote: note }: Pick<Proposal, 'cost' | 'priceNote'>,
  { travelers, currency }: PlanMoney,
): Pick<Activity, 'estimatedCost' | 'priceDetail'> {
  if (cost === undefined) return { estimatedCost: 0 };
  const priceDetail: Activity['priceDetail'] = {
    category: cost > 0 ? 'paid' : 'free',
    amount: cost,
    perPerson: Math.round((cost / Math.max(1, travelers)) * 100) / 100,
    currency,
    // never a fact: no provider confirmed it
    description: note ? `Estimate. ${note}` : 'Estimate',
  };
  return { estimatedCost: cost, priceDetail };
}

/** By then museums have closed, and what is still planned indoors is a concert or a play. */
const EVENING_INDOORS = 19 * 60;

/** Whether the time is the point of a stop: outdoors for the light, indoors for what is on. */
const isEvening = ({ type, indoor, start = 0 }: Proposal) =>
  type !== 'food' && type !== 'nightlife' && start >= (indoor ? EVENING_INDOORS : EARLIEST_EVENING);

/** The activity as proposed, before anything confirmed it. */
export function proposedActivity(
  proposal: Proposal,
  id: string,
  city: string,
  fallbackStart: number,
  plan: PlanMoney,
): Activity {
  const about = [proposal.indoor ? 'indoor' : 'outdoor', ...(isEvening(proposal) ? [EVENING_TAG] : [])];
  return {
    id,
    time: formatTime(Math.min(23 * 60 + 55, proposal.start ?? fallbackStart)),
    title: proposal.name,
    description: proposal.description,
    location: city,
    type: proposal.type,
    durationMinutes: proposal.durationMinutes,
    ...priceOf(proposal, plan),
    isLocked: false,
    feedback: 'neutral',
    verification: 'unverified',
    tags: [...new Set([...proposal.tags, ...about])],
    ...(proposal.why ? { why: proposal.why } : {}),
    ...(proposal.tips.length > 0 ? { tips: proposal.tips } : {}),
    ...(proposal.mustBook ? { bookingRequired: true } : {}),
  };
}

/**
 * Attaches what the provider confirmed. Google names, addresses and website URLs are view-time
 * content, so only the place id and coordinates go onto the activity.
 */
export function withPlace(activity: Activity, found: Extract<Resolution, { status: 'matched' }>): Activity {
  const { place, details, confidence } = found;
  const google = place.provider === 'google';
  const website = google ? undefined : details?.websiteUri;
  const next: Activity = {
    ...activity,
    place: placeRef(place, activity.title),
    coordinates: place.location,
    // a place found without a name to compare is not a confirmed match
    verification: confidence === 'verified' ? 'verified' : 'ambiguous',
    ...(!google && place.address ? { location: place.address } : {}),
  };
  if (website && isSafeHttpUrl(website)) {
    next.links = [{ kind: 'official', label: 'Official website', url: website }];
  }
  return next;
}

export const unverifiedWarning = (reason: 'not_found' | 'failed' | 'ambiguous'): ActivityWarning => ({
  code: 'unverified_place',
  severity: reason === 'ambiguous' ? 'info' : 'warn',
  message: {
    not_found: 'We could not confirm this place. Check it before you go.',
    failed: 'This place could not be checked right now.',
    ambiguous: 'This may not be the exact place meant. Check the name on the map.',
  }[reason],
});

/** Maps links are rebuilt from the finished trip, so they use each day's city. */
export function withMapsLinks(itinerary: Itinerary): Itinerary {
  return {
    ...itinerary,
    days: itinerary.days.map((day) => ({
      ...day,
      activities: day.activities.map((activity) => {
        if (!activity.coordinates && !activity.place) return activity;
        const url = activityMapsUrl(activity, itinerary);
        return url ? { ...activity, googleMapsUrl: url } : activity;
      }),
    })),
  };
}

export const isOutdoor = (activity: Activity) =>
  activity.tags?.some((t) => fold(t) === 'outdoor') ?? activity.type === 'nature';
