/**
 * Three swaps for one stop. The model proposes; only places that are confirmed, nearby, open at
 * that time and not already in the trip are offered.
 */
import type { AlternativesRequest, AlternativesResponse } from '../../../shared/api.ts';
import { checkOpen, timelineStarts } from '../../../shared/engine/index.ts';
import { activityMapsUrl } from '../../../shared/links.ts';
import type { NewActivity, ProposedChange } from '../../../shared/ops.ts';
import { mergePreferences } from '../../../shared/personalization.ts';
import type { Activity } from '../../../shared/schemas.ts';
import { mapLimit } from '../../lib/concurrency.ts';
import { AppError } from '../../lib/errors.ts';
import { stableId } from '../../lib/hash.ts';
import { requireLlm } from '../../lib/llm.ts';
import { clip } from '../../lib/prompt.ts';
import type { AppDeps } from '../../types.ts';
import { createAreaFinder, storedAreas, type Area } from './areas.ts';
import { runClock } from './async.ts';
import { languageCode, requireRealDates } from './context.ts';
import { CAPS, LIMITS, type Limits } from './limits.ts';
import { AlternativesSchema, STOP_TYPES, type StopType } from './llmSchemas.ts';
import { askModel } from './model.ts';
import { unsuitable } from './needs.ts';
import { alternativesPrompt } from './prompts.ts';
import { createResolver } from './resolve.ts';
import { proposedActivity, toProposal, withPlace, type Proposal } from './stops.ts';
import { samePlaceName, words } from './text.ts';

/** "Near the original": how far a swap may be from the stop it replaces. */
const NEARBY_METERS = 15_000;

export async function suggestAlternatives(
  deps: AppDeps,
  req: AlternativesRequest,
  signal: AbortSignal,
  limits: Limits = LIMITS,
): Promise<AlternativesResponse> {
  const llm = requireLlm(deps);
  const within = runClock(limits.alternativesMs);
  const { itinerary, activityId, hint } = req;
  requireRealDates(itinerary.days.map((d) => d.date));
  const day = itinerary.days.find((d) => d.activities.some((a) => a.id === activityId));
  const index = day?.activities.findIndex((a) => a.id === activityId) ?? -1;
  const original = day?.activities[index];
  if (!day || !original) throw new AppError('not_found', 'That activity is not part of the trip.');

  const preferences = mergePreferences(req.profile?.preferences, itinerary.preferences);
  const city = day.city ?? itinerary.destination;
  const all = itinerary.days.flatMap((d) => d.activities);
  const start = timelineStarts(day.activities)[index] ?? 12 * 60;

  const { system, prompt } = alternativesPrompt({
    destination: itinerary.destination,
    currency: itinerary.currency,
    stop: {
      title: original.title,
      type: original.type,
      time: original.time,
      date: day.date,
      durationMinutes: original.durationMinutes,
      area: city,
    },
    hint,
    taken: all.map((a) => clip(a.title, 100)),
    profile: req.profile,
    preferences,
  });
  const { object: answer } = await askModel(
    llm,
    {
      tier: 'smart',
      thinking: 'low',
      purpose: 'planner.alternatives',
      schema: AlternativesSchema,
      system,
      prompt,
    },
    within(limits.editMs, limits.afterVerifyMs),
    signal,
  );

  const kind = STOP_TYPES.includes(original.type as StopType) ? (original.type as StopType) : undefined;
  const seen: string[] = all.map((a) => a.title);
  const proposals = answer.options.slice(0, 8).flatMap((option): Proposal[] => {
    const proposal = toProposal({ ...option, ...(kind ? { type: kind } : {}) }, city);
    if (!proposal || seen.some((title) => samePlaceName(proposal.name, title))) return [];
    seen.push(proposal.name);
    return [proposal];
  });

  const lang = languageCode(preferences);
  const lookups = { limits, signal, languageCode: lang, left: () => within(Infinity) };
  const resolver = createResolver(deps, lookups);
  const areas = storedAreas(createAreaFinder(deps, lookups), itinerary);
  const area: Area = original.coordinates
    ? { center: original.coordinates, radiusMeters: NEARBY_METERS }
    : await areas.areaOf(day);
  const ignore = new Set(words(`${itinerary.destination} ${city}`));
  const found = await mapLimit(
    proposals,
    CAPS.lookupConcurrency,
    async (proposal) => ({
      proposal,
      resolution: await resolver.resolve({
        name: proposal.name,
        query: proposal.query,
        localName: proposal.localName,
        type: proposal.type,
        area,
        date: day.date,
        ignore,
      }),
    }),
    signal,
  );
  if (proposals.length > 0 && found.every((f) => f.resolution.status === 'failed')) {
    throw new AppError('provider_unavailable', 'Places could not be checked right now. Please try again.', {
      retryable: true,
    });
  }

  const usedPlaces = new Set(all.flatMap((a) => (a.place ? [a.place.id] : [])));
  const length = Math.min(24 * 60, Math.max(5, original.durationMinutes));
  const alternatives: ProposedChange[] = [];
  for (const { proposal, resolution } of found) {
    if (alternatives.length >= CAPS.alternatives) break;
    if (resolution.status !== 'matched' || usedPlaces.has(resolution.place.id)) continue;
    if (unsuitable(preferences, proposal.type, resolution.details)) continue;
    const hours = resolution.details?.openingHours;
    if (hours) {
      const { status } = checkOpen(hours, day.date, start, length);
      if (status === 'closed' || status === 'partial') continue;
    }
    usedPlaces.add(resolution.place.id);

    const draft = proposedActivity({ ...proposal, start }, activityId, city, start, {
      travelers: itinerary.travelers ?? 1,
      currency: itinerary.currency,
    });
    const activity = withPlace({ ...draft, time: original.time, durationMinutes: length }, resolution);
    alternatives.push({
      id: stableId('alt', activityId, resolution.place.id),
      summary: clip(`Swap ${original.title} for ${proposal.name}`, 200),
      rationale: proposal.why || proposal.description || 'A nearby option of the same kind.',
      ops: [{ op: 'replace_activity', activityId, activity: asNewActivity(activity, itinerary) }],
    });
  }
  return { alternatives };
}

function asNewActivity(activity: Activity, itinerary: AlternativesRequest['itinerary']): NewActivity {
  const url = activityMapsUrl(activity, itinerary);
  return {
    title: clip(activity.title, 200),
    description: activity.description,
    location: clip(activity.location, 300),
    type: activity.type,
    time: activity.time,
    durationMinutes: activity.durationMinutes,
    estimatedCost: activity.estimatedCost,
    priceDetail: activity.priceDetail,
    coordinates: activity.coordinates,
    place: activity.place,
    ...(activity.verification === 'ambiguous' ? { verification: 'ambiguous' } : {}),
    tags: activity.tags,
    why: activity.why && clip(activity.why, 400),
    tips: activity.tips,
    links: activity.links,
    ...(url ? { googleMapsUrl: url } : {}),
  };
}
