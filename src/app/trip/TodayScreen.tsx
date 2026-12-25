import { PlaceDetailsPanel } from '../../features/places/index.ts';
import { TodayPage } from '../../features/today/index.ts';
import { useTrip } from '../../lib/stores/trips.ts';
import { RegionBoundary } from './RegionBoundary.tsx';
import { TripNotFound } from './TripNotFound.tsx';
import { useTripView } from './useTripView.ts';

export function TodayScreen({ tripId }: { tripId: string }) {
  const exists = useTrip(tripId) !== undefined;
  return exists ? <OpenDay tripId={tripId} /> : <TripNotFound />;
}

function OpenDay({ tripId }: { tripId: string }) {
  const ready = useTripView(tripId);
  if (!ready) return null;
  return (
    <>
      <TodayPage tripId={tripId} />
      <RegionBoundary name="Place details">
        <PlaceDetailsPanel tripId={tripId} />
      </RegionBoundary>
    </>
  );
}
