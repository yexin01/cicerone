/** `lookup_places`: find real places, show them as cards, hand the model handles. */
import { z } from 'zod';
import { haversineMeters } from '../../../../shared/engine/geo.ts';
import {
  LatLngSchema,
  PlaceSummarySchema,
  type LatLng,
  type PlaceSummary,
} from '../../../../shared/schemas.ts';
import { anySignal } from '../../../lib/abort.ts';
import { mapLimit } from '../../../lib/concurrency.ts';
import { throwIfAborted } from '../../../lib/errors.ts';
import { oneLine, words } from '../text.ts';
import { findStop, tripCenter } from '../trip.ts';
import { defineTool, type ChatTool, type Turn } from './turn.ts';
import { placeInView } from './where.ts';

const NearSchema = z.union([
  z.enum(['trip_center', 'selected_activity', 'user', 'accommodation']),
  LatLngSchema,
]);
export type Near = z.infer<typeof NearSchema>;

const Parameters = z.object({
  queries: z
    .array(z.string().trim().min(1).max(200))
    .min(1)
    .max(4)
    .describe('Specific place names, or category searches such as "ramen near Shibuya"'),
  near: NearSchema.optional().describe('What to search around; defaults to the trip'),
  type: z.string().max(60).optional().describe('Place type such as restaurant, museum or cafe'),
  openNow: z.boolean().optional(),
  limit: z.number().int().min(1).max(6).optional().describe('Results per query, default 3'),
});

/** The point a search starts from, with a note when the one asked for is not available. */
export async function anchorFor(
  turn: Turn,
  near: Near | undefined,
  signal: AbortSignal,
): Promise<{ point?: LatLng; note?: string }> {
  if (typeof near === 'object') return { point: near };
  if (!near) return { point: (await placeInView(turn, signal))?.location };

  const { itinerary, context } = turn.req;
  const asked = {
    selected_activity: findStop(itinerary, context?.selectedActivityId ?? '')?.activity.coordinates,
    user: context?.userLocation,
    accommodation: itinerary?.logistics.accommodation.coordinates,
    trip_center: tripCenter(itinerary),
  }[near];
  if (asked) return { point: asked };
  const point = (await placeInView(turn, signal))?.location;
  if (near === 'trip_center') return { point };
  const missing = near.replaceAll('_', ' ');
  return { point, note: `The ${missing} position is not known; searched around the trip instead.` };
}

const nameKey = (name: string) => words(name).join(' ');

function inTrip(turn: Turn, place: PlaceSummary, label: string): boolean {
  const itinerary = turn.req.itinerary;
  if (!itinerary) return false;
  const stops = itinerary.days.flatMap((d) => d.activities);
  const refs = [...stops.map((a) => a.place), itinerary.logistics.accommodation.place];
  if (refs.some((ref) => ref?.provider === place.provider && ref.id === place.id)) return true;
  const key = nameKey(label);
  return key !== '' && stops.some((a) => nameKey(a.title) === key);
}

/** For all searches of a call, less than the call itself may take: what was found by then is shown. */
const SEARCH_MS = 15_000;

export function lookupPlacesTool(turn: Turn): ChatTool {
  const { places: provider } = turn.deps;
  const reference = provider.content === 'reference';
  const google = provider.id === 'google' && !reference;

  return defineTool({
    name: 'lookup_places',
    description: [
      'Find real places. The traveler sees them as cards.',
      reference
        ? 'Results carry no names: search for particular places by name, one per query.'
        : 'Use a specific name to find one place, best as signs there write it, or a category with an area.',
      google
        ? "To put a particular place in the trip, search for it by its name, and never copy a result's name or address into a stop."
        : '',
    ]
      .filter(Boolean)
      .join(' '),
    parameters: Parameters,
    maxCalls: 6,
    lookup: true,
    timeoutMs: 20_000,
    fallbackLabel: 'Looking up places',
    label: ({ queries }) => {
      const shown = queries.slice(0, 2).map((q) => oneLine(q, 50));
      const more = queries.length > 2 ? ` and ${queries.length - 2} more` : '';
      return `Looking up ${shown.join(', ')}${more}`;
    },
    run: async ({ queries, near, type, openNow, limit = 3 }, { signal: caller, emit }) => {
      const anchor = await anchorFor(turn, near, caller);
      const signal = anySignal([caller, AbortSignal.timeout(SEARCH_MS)]);
      let failures = 0;
      const found = await mapLimit(
        queries,
        2,
        async (query) => {
          try {
            const results = await provider.searchText({
              query,
              near: anchor.point,
              type,
              openNow,
              // asked for one or two, a provider looks for a place of that name: no "pharmacy nearby"
              limit: Math.max(3, limit),
              signal,
            });
            return { query, results: results.slice(0, limit) };
          } catch {
            throwIfAborted(caller);
            failures += 1;
            return { query, results: [] as PlaceSummary[] };
          }
        },
        caller,
      );
      if (failures === queries.length) return { error: 'Place search is not available right now.' };

      const cards = new Map<string, PlaceSummary>();
      const answer = found.map(({ query, results }) => ({
        query,
        places: results.flatMap((result) => {
          // under `reference` only the id and position are the provider's; the name is our query
          const raw = reference
            ? { provider: result.provider, id: result.id, name: query, location: result.location }
            : result;
          const card = PlaceSummarySchema.safeParse(raw);
          if (!card.success) return [];
          const place = card.data;
          const label = oneLine(place.name, 80) || oneLine(query, 80);
          const known = turn.handles.add(
            {
              provider: place.provider,
              id: place.id,
              label,
              location: place.location,
              address: place.address,
            },
            query,
          );
          cards.set(`${place.provider}:${place.id}`, place);
          const kind = place.primaryTypeLabel ?? place.primaryType;
          return [
            {
              handle: known.handle,
              label,
              ...(reference || !kind ? {} : { type: oneLine(kind, 40) }),
              ...(anchor.point && place.location
                ? { distanceMeters: Math.round(haversineMeters(anchor.point, place.location) / 10) * 10 }
                : {}),
              ...(place.businessStatus?.startsWith('closed_')
                ? { closed: place.businessStatus.slice('closed_'.length) }
                : {}),
              inTrip: inTrip(turn, place, label),
            },
          ];
        }),
      }));

      if (cards.size > 0) {
        turn.flags.places = true;
        await emit({ type: 'places', places: [...cards.values()].slice(0, 12) });
      }
      return {
        ...(cards.size === 0
          ? { error: 'Nothing was found. Try the name that signs there have, or a category with an area.' }
          : {}),
        results: answer,
        ...(anchor.note ? { note: anchor.note } : {}),
        ...(failures > 0 ? { incomplete: 'Some searches failed.' } : {}),
      };
    },
    summarize: (result) => {
      if (!Array.isArray(result.results)) return undefined;
      const count = (result.results as { places: unknown[] }[]).reduce((n, r) => n + r.places.length, 0);
      if (count === 0) return 'Nothing found';
      return count === 1 ? '1 place found' : `${count} places found`;
    },
  });
}
