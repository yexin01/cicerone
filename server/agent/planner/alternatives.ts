/**
 * Three swaps for one stop. The model proposes; only places that are confirmed, nearby, open at
 * that time and not already in the trip are offered.
 */
import type { AlternativesRequest, AlternativesResponse } from '../../../shared/api.ts';
import { centroid, checkOpen } from '../../../shared/engine/index.ts';
import { timelineStarts } from '../../../shared/engine/internal.ts';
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
import { withDeadline } from './async.ts';
import { unsuitable } from './assemble.ts';
import { languageCode } from './context.ts';
import { CAPS, LIMITS, type Limits } from './limits.ts';
import { AlternativesSchema, STOP_TYPES, type StopType } from './llmSchemas.ts';
import { alternativesPrompt } from './prompts.ts';
import { CITY_RADIUS_METERS } from './research.ts';
import { createResolver } from './resolve.ts';
import { proposedActivity, toProposal, withPlace, type Proposal } from './stops.ts';
import { samePlaceName } from './text.ts';

/** "Near the original": how far a swap may be from the stop it replaces. */
const NEARBY_METERS = 15_000;

export async function suggestAlternatives(
  deps: AppDeps,
  req: AlternativesRequest,
  signal: AbortSignal,
  limits: Limits = LIMITS,
): Promise<AlternativesResponse> {
  const llm = requireLlm(deps);
  const { itinerary, activityId, hint } = req;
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
  const answer = await withDeadline(
    (s) =>
      llm.generateObject({
        tier: 'smart',
        purpose: 'planner.alternatives',
        schema: AlternativesSchema,
        system,
        prompt,
        signal: s,
      }),
    limits.editMs,
    signal,
  );

  const kind = STOP_TYPES.includes(original.type as StopType) ? (original.type as StopType) : undefined;
  const seen: string[] = all.map((a) => a.title);
  const proposals = answer.object.options.slice(0, 8).flatMap((option): Proposal[] => {
    const proposal = toProposal({ ...option, ...(kind ? { type: kind } : {}) }, city);
    if (!proposal || seen.some((title) => samePlaceName(proposal.name, title))) return [];
    seen.push(proposal.name);
    return [proposal];
  });

  const center =
    original.coordinates ??
    centroid(day.activities.flatMap((a) => (a.coordinates ? [a.coordinates] : []))) ??
    itinerary.center;
  const resolver = createResolver(deps, { limits, signal, languageCode: languageCode(preferences) });
  const found = await mapLimit(
    proposals,
    CAPS.lookupConcurrency,
    async (proposal) => ({
      proposal,
      resolution: await resolver.resolve({
        name: proposal.name,
        query: proposal.query,
        type: proposal.type,
        area: { center, radiusMeters: original.coordinates ? NEARBY_METERS : CITY_RADIUS_METERS },
        date: day.date,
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
    if (unsuitable(preferences, proposal, resolution.details)) continue;
    const hours = resolution.details?.openingHours;
    if (hours) {
      const { status } = checkOpen(hours, day.date, start, length);
      if (status === 'closed' || status === 'partial') continue;
    }
    usedPlaces.add(resolution.place.id);

    const draft = proposedActivity(proposal, activityId, city, start, {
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
    tags: activity.tags,
    why: activity.why && clip(activity.why, 400),
    tips: activity.tips,
    links: activity.links,
    ...(url ? { googleMapsUrl: url } : {}),
  };
}
