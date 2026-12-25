import type { Itinerary } from '../../../shared/schemas.ts';

/** Questions worth asking about this trip, for a conversation that has not started. */
export function starterPrompts(
  trip: Itinerary | undefined,
  inView: number | undefined,
  today: string,
): string[] {
  const day =
    trip?.days.find((d) => d.dayNumber === inView) ??
    trip?.days.find((d) => d.date >= today) ??
    trip?.days[0];
  if (!trip || !day) return ['What can you help me with?'];

  const n = day.dayNumber;
  const hotel = trip.logistics.accommodation.name?.trim();
  return [
    `Give me a rainy-day version of day ${n}`,
    `Make day ${n} less packed`,
    hotel ? 'Where is the best dinner near my hotel?' : `Find a good dinner spot for day ${n}`,
    'What should I book ahead?',
  ];
}
