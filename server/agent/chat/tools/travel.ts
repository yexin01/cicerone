/** `travel_time`: how long it takes to get from one stop or place to another. */
import { z } from 'zod';
import { walkLimitMinutes } from '../../../../shared/engine/transport.ts';
import { formatDuration } from '../../../../shared/format.ts';
import {
  LatLngSchema,
  TravelModeSchema,
  type TransportOption,
  type TravelMode,
} from '../../../../shared/schemas.ts';
import type { RoutePoint } from '../../../types.ts';
import { effectivePreferences } from '../prompt.ts';
import { oneLine } from '../text.ts';
import { findStop } from '../trip.ts';
import { defineTool, type ChatTool, type Turn } from './turn.ts';

const Endpoint = z.union([z.string().min(1).max(300), LatLngSchema]);

const Parameters = z.object({
  from: Endpoint.describe('Activity id, lookup_places handle, "accommodation", "user" or coordinates'),
  to: Endpoint.describe('Same forms as `from`'),
  modes: z.array(TravelModeSchema).min(1).max(4).optional(),
});

const DEFAULT_MODES: TravelMode[] = ['walk', 'transit', 'drive'];

/** A way of traveling in a sentence: "12 min on foot". */
export const BY_MODE: Record<TransportOption['mode'], string> = {
  walk: 'on foot',
  transit: 'by public transport',
  drive: 'by car',
  taxi: 'by taxi',
  bicycle: 'by bike',
  other: 'by other means',
};

type Resolved = { point: RoutePoint; name: string } | { error: string };

/** Routers read `placeId` as a Google place id; an OpenStreetMap or demo id would break the query. */
const googleId = (ref: { provider: string; id: string } | undefined) =>
  ref?.provider === 'google' ? ref.id : undefined;

function resolve(turn: Turn, endpoint: z.infer<typeof Endpoint>): Resolved {
  if (typeof endpoint !== 'string') return { point: { location: endpoint }, name: 'the given point' };
  const { itinerary, context } = turn.req;

  if (endpoint === 'accommodation') {
    const stay = itinerary?.logistics.accommodation;
    const address = [stay?.name, stay?.address].filter(Boolean).join(', ');
    if (stay && (stay.coordinates || address)) {
      return {
        point: stay.coordinates ? { location: stay.coordinates } : { address },
        name: stay.name || 'your stay',
      };
    }
    return { error: 'Where the traveler is staying is not known.' };
  }
  if (endpoint === 'user') {
    return context?.userLocation
      ? { point: { location: context.userLocation }, name: 'your location' }
      : { error: "The traveler's location is not shared." };
  }

  const known = turn.handles.get(endpoint);
  if (known) return { point: { location: known.location, placeId: googleId(known) }, name: known.label };

  const stop = findStop(itinerary, endpoint)?.activity;
  if (stop) {
    const placeId = googleId(stop.place);
    const point: RoutePoint = {
      location: stop.coordinates,
      placeId,
      ...(stop.coordinates || placeId
        ? {}
        : { address: `${stop.location || stop.title}, ${itinerary?.destination ?? ''}` }),
    };
    return { point, name: stop.title };
  }
  return { error: `"${oneLine(endpoint, 60)}" is not a stop, a place handle or coordinates.` };
}

export function travelTimeTool(turn: Turn): ChatTool {
  return defineTool({
    name: 'travel_time',
    description: 'Travel time and distance between two stops or places, per mode.',
    parameters: Parameters,
    maxCalls: 8,
    fallbackLabel: 'Checking travel time',
    label: ({ from, to }) => {
      const a = resolve(turn, from);
      const b = resolve(turn, to);
      return 'name' in a && 'name' in b
        ? `Checking travel time from ${oneLine(a.name, 40)} to ${oneLine(b.name, 40)}`
        : 'Checking travel time';
    },
    run: async ({ from, to, modes }, { signal }) => {
      const origin = resolve(turn, from);
      const destination = resolve(turn, to);
      if ('error' in origin) return { error: origin.error };
      if ('error' in destination) return { error: destination.error };

      const prefs = effectivePreferences(turn.req);
      const options = await turn.deps.routing.computeLeg({
        origin: origin.point,
        destination: destination.point,
        modes: modes ?? (prefs.transportModes?.length ? prefs.transportModes : DEFAULT_MODES),
        currency: turn.req.itinerary?.currency,
        travelers: turn.req.itinerary?.travelers,
        signal,
      });
      if (options.length === 0) {
        const vague = [origin, destination].find((end) => !end.point.location && !end.point.placeId);
        return {
          error: vague
            ? `The exact position of ${oneLine(vague.name, 60)} is not known. Look it up with lookup_places and pass the handle.`
            : 'No route could be found between these two.',
        };
      }
      // our own estimates need no credit
      const routed = options.some((o) => o.source !== 'estimate' && o.source !== 'mock');
      const credit = routed ? turn.deps.routing.attribution?.() : undefined;
      return {
        from: oneLine(origin.name, 80),
        to: oneLine(destination.name, 80),
        ...(credit ? { credit } : {}),
        maxWalkMinutes: walkLimitMinutes(prefs),
        options: options.map((o) => ({
          mode: o.mode,
          minutes: Math.ceil(o.durationMinutes),
          ...(o.distanceMeters === undefined ? {} : { distanceMeters: Math.round(o.distanceMeters) }),
          ...(o.cost === undefined ? {} : { estimatedCost: o.cost }),
          ...(o.source === 'estimate' || o.source === 'mock' ? { approximate: true } : {}),
        })),
      };
    },
    summarize: (result) => {
      if (!Array.isArray(result.options)) return undefined;
      const options = result.options as {
        mode: TransportOption['mode'];
        minutes: number;
        approximate?: boolean;
      }[];
      const limit = Number(result.maxWalkMinutes);
      const best =
        options.find((o) => o.mode === 'walk' && o.minutes <= limit) ??
        options.toSorted((a, b) => a.minutes - b.minutes).find((o) => o.mode !== 'walk') ??
        options[0];
      if (!best) return undefined;
      // Google asks for its walking and cycling notice wherever such a route is shown
      const lines = typeof result.credit === 'string' ? result.credit.split(' · ') : [];
      const credit = best.mode === 'walk' || best.mode === 'bicycle' ? lines : lines.slice(0, 1);
      const duration = `${best.approximate ? 'about ' : ''}${formatDuration(best.minutes)}`;
      return [`${duration} ${BY_MODE[best.mode]}`, ...credit].join(' · ');
    },
  });
}
