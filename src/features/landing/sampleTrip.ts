/** A ready-made trip for looking around in demo mode, where planning is instant and made up. */

import { generateTrip } from '../../lib/api/endpoints.ts';
import { getProfileForRequest } from '../../lib/stores/profile.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { addDays, todayInTimeZone } from '../../../shared/engine/time.ts';

const PREFIX = 'Sample trip: ';

/** Resolves with the sample trip's id, planning it the first time. */
export async function openSampleTrip(signal: AbortSignal): Promise<string> {
  const { trips, meta } = useTripsStore.getState();
  const existing = Object.values(trips).find(
    (trip) => meta[trip.id]?.origin === 'demo' && trip.title.startsWith(PREFIX),
  );
  if (existing) return existing.id;

  const transfer = { type: 'flight' as const, location: '', time: '' };
  const { itinerary } = await generateTrip(
    {
      input: {
        destination: 'Rome',
        startDate: addDays(todayInTimeZone(), 30),
        durationDays: 3,
        travelers: 2,
        interests: ['food', 'history', 'art'],
        logistics: { arrival: transfer, departure: transfer, accommodation: { name: '', address: '' } },
      },
      profile: getProfileForRequest(),
    },
    { signal },
  );
  const title = `${PREFIX}${itinerary.title || '3 days in Rome'}`;
  return useTripsStore.getState().createTrip({ ...itinerary, title }, { origin: 'demo' });
}
