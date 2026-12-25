/**
 * The trip on a map. A Google map where the deployment has one, otherwise OpenStreetMap; only the
 * library that is used is downloaded. Google places are never drawn on another provider's map,
 * also not when the Google map cannot be shown.
 */

import { X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button, Callout, IconButton } from '../../components/ui/index.ts';
import { useCapabilities, type Capabilities } from '../../lib/config.ts';
import { useTrip } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { reloadCanvases } from './canvases.ts';
import { googleKeyRejected } from './googleAuth.ts';
import type { GoogleFailure } from './GoogleCanvas.tsx';
import { hasGooglePositions } from './mapModel.ts';
import { MapView } from './MapView.tsx';
import { MapLoading } from './MapLoading.tsx';
import { PlaceList } from './PlaceList.tsx';

export interface TripMapProps {
  tripId: string;
  readOnly?: boolean;
}

export function TripMap({ tripId, readOnly = false }: TripMapProps) {
  const capabilities = useCapabilities();
  const trip = useTrip(tripId);
  if (!trip) return null;
  if (capabilities.status === 'loading') return <MapLoading />;
  return (
    <ChosenMap key={tripId} tripId={tripId} trip={trip} readOnly={readOnly} capabilities={capabilities} />
  );
}

const REASONS: Record<GoogleFailure, string> = {
  load: 'Google Maps could not be reached. It may be blocked by your network or browser.',
  timeout: 'Google Maps did not answer in time.',
  auth: 'Google did not accept this site’s map key.',
};

function ChosenMap({
  tripId,
  trip,
  readOnly,
  capabilities,
}: {
  tripId: string;
  trip: Itinerary;
  readOnly: boolean;
  capabilities: Capabilities;
}) {
  const [failure, setFailure] = useState<GoogleFailure | null>(() => (googleKeyRejected() ? 'auth' : null));
  const [attempt, setAttempt] = useState(0);
  const [noticeClosed, setNoticeClosed] = useState(false);
  const { tiles, googleMaps } = capabilities;
  const browserKey = capabilities.mapKind === 'google' ? googleMaps?.browserKey : undefined;

  const restart = () => {
    reloadCanvases();
    setAttempt((n) => n + 1);
  };
  // Google's script accepts a key only once per page.
  const retryGoogle = () => {
    if (failure === 'auth') window.location.reload();
    else {
      setFailure(null);
      setNoticeClosed(false);
      restart();
    }
  };
  const retryButton = (
    <Button size="sm" variant="outline" className="touch-target" onClick={retryGoogle}>
      {failure === 'auth' ? 'Reload the page' : 'Try Google Maps again'}
    </Button>
  );

  if (browserKey && !failure) {
    return (
      <MapView
        key={`google:${attempt}`}
        tripId={tripId}
        trip={trip}
        readOnly={readOnly}
        provider={{ kind: 'google', browserKey, mapId: googleMaps?.mapId, onFailure: setFailure }}
        onRestart={restart}
      />
    );
  }

  if (browserKey && failure && hasGooglePositions(trip)) {
    return <NoGoogleMap trip={trip} reason={REASONS[failure]} action={retryButton} />;
  }

  return (
    <MapView
      key={`leaflet:${attempt}`}
      tripId={tripId}
      trip={trip}
      readOnly={readOnly}
      provider={{ kind: 'leaflet', tiles }}
      onRestart={restart}
      notice={
        browserKey && failure && !noticeClosed ? (
          <div
            role="status"
            className="pointer-events-auto flex max-w-sm items-start gap-1 rounded-md border border-border bg-surface py-2 pr-1 pl-3 text-caption shadow-sm"
          >
            <div className="flex flex-col items-start gap-2">
              <p>{REASONS[failure]} This is OpenStreetMap instead.</p>
              {retryButton}
            </div>
            <IconButton
              label="Dismiss"
              size="sm"
              className="touch-target -mt-1"
              onClick={() => setNoticeClosed(true)}
            >
              <X aria-hidden="true" />
            </IconButton>
          </div>
        ) : undefined
      }
    />
  );
}

/** Google places may not move to another map, so the plan is listed with links to Google Maps. */
function NoGoogleMap({ trip, reason, action }: { trip: Itinerary; reason: string; action: ReactNode }) {
  const day = useUiStore((s) => s.selectedDayNumber);
  return (
    <div className="h-full w-full overflow-y-auto p-3">
      <Callout tone="warning" title="The Google map could not be loaded" action={action} live>
        <p>{reason}</p>
        <p>Your places came from Google, so they are not drawn on another map.</p>
      </Callout>
      <div className="mt-4">
        <PlaceList
          trip={trip}
          dayNumber={trip.days.some((d) => d.dayNumber === day) ? day : null}
          pins={[]}
          onDetails={(activity) =>
            useUiStore.getState().openDetails({
              activityId: activity.id,
              name: activity.title,
              ...(activity.place ? { place: activity.place } : {}),
            })
          }
        />
      </div>
    </div>
  );
}
