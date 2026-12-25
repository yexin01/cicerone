// Walking-skeleton version: the map workstream (U2a) replaces this file and keeps the props.
import { lazy, Suspense } from 'react';
import { EmptyState, LoadingBlock } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useTrip } from '../../lib/stores/trips.ts';

export interface TripMapProps {
  tripId: string;
  readOnly?: boolean;
}

// Leaflet is only downloaded when an OpenStreetMap map is actually shown.
const LeafletTripMap = lazy(() =>
  import('./LeafletTripMap.tsx').then((module) => ({ default: module.LeafletTripMap })),
);

export function TripMap({ tripId }: TripMapProps) {
  const { mapKind, status, tiles } = useCapabilities();
  const exists = useTrip(tripId) !== undefined;
  if (!exists) return null;
  if (status === 'loading') return <LoadingBlock label="Loading the map" className="h-full w-full" />;
  if (mapKind === 'google') {
    return (
      <div className="flex h-full w-full items-center justify-center p-4">
        <EmptyState
          headingLevel={2}
          title="Google map not available yet"
          description="This preview does not draw Google places on another map. Your plan lists every stop, and each one opens in Google Maps."
        />
      </div>
    );
  }
  return (
    <Suspense fallback={<LoadingBlock label="Loading the map" className="h-full w-full" />}>
      <LeafletTripMap key={tripId} tripId={tripId} tiles={tiles} />
    </Suspense>
  );
}
