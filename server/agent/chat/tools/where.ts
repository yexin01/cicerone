/** Where on the map a question is about, for searches and forecasts. */
import type { DayPlan, LatLng } from '../../../../shared/schemas.ts';
import type { GeocodeResult } from '../../../types.ts';
import { tolerate } from '../../planner/async.ts';
import { bordersOf } from '../../shared/area.ts';
import { today } from '../prompt.ts';
import { dayCenter, dayInView, findStop, tripCenter } from '../trip.ts';
import type { Turn } from './turn.ts';

const GEOCODE_MS = 4_000;

export interface Spot {
  location: LatLng;
  /** The borders of the island or region that only its name is known of, and this is the middle of. */
  area?: GeocodeResult['boundingBox'];
}

const spot = (location: LatLng | undefined): Spot | undefined => location && { location };

/** Where a day is spent. When no stop of its city has a position, the city is looked up by name. */
export async function placeOfDay(
  turn: Turn,
  day: DayPlan | undefined,
  signal: AbortSignal,
): Promise<Spot | undefined> {
  const { itinerary } = turn.req;
  const known = spot(dayCenter(itinerary, day));
  if (known || !itinerary) return known;
  const [found] = await tolerate(
    (s) =>
      turn.deps.geocoding.geocode({
        query: day?.city ?? itinerary.destination,
        // of two towns with that name, the one on the way is meant
        near: itinerary.center,
        limit: 1,
        signal: s,
      }),
    [],
    GEOCODE_MS,
    signal,
  );
  return found && { location: found.location, area: bordersOf(found) };
}

/** What the traveler is looking at: the trip's city, or the day in view of a trip through several. */
export async function placeInView(turn: Turn, signal: AbortSignal): Promise<Spot | undefined> {
  const { itinerary, context } = turn.req;
  if (!itinerary) return spot(context?.userLocation);
  const { selectedDayNumber, selectedActivityId } = context ?? {};
  const stop = selectedActivityId ? findStop(itinerary, selectedActivityId) : undefined;
  if (stop?.activity.coordinates) return spot(stop.activity.coordinates);
  const day = dayInView(itinerary, {
    selectedDayNumber,
    selectedActivityId,
    today: today(turn.deps, turn.req),
  });
  const picked = stop !== undefined || day?.dayNumber === selectedDayNumber;
  return (picked ? undefined : spot(tripCenter(itinerary))) ?? placeOfDay(turn, day, signal);
}
