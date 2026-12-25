/** The trip screen for somebody else's plan: timeline and map, read-only. */

import { Users } from 'lucide-react';
import { useLocation } from 'wouter';
import { RegionBoundary } from '../../../app/trip/RegionBoundary.tsx';
import { TripWorkspaceLayout } from '../../../app/trip/TripWorkspaceLayout.tsx';
import { useTripView } from '../../../app/trip/useTripView.ts';
import { Badge, Button, LinkButton, toast, useDocumentTitle } from '../../../components/ui/index.ts';
import { useTrip, useTripsStore } from '../../../lib/stores/trips.ts';
import { useUiStore } from '../../../lib/stores/ui.ts';
import { useTripHydration } from '../../../lib/trip/hydrate.ts';
import { countLabel, formatTripDates, tripName } from '../../../lib/trip/labels.ts';
import { useLegSync } from '../../../lib/trip/legSync.ts';
import { ItineraryWorkspace } from '../../itinerary/index.ts';
import { TripMap } from '../../map/index.ts';
import { PlaceDetailsPanel } from '../../places/index.ts';
import { ExportMenu } from '../ExportMenu.tsx';
import { includedPrivately } from '../model/privacy.ts';

/** How the trip got here, which decides what the sender can still do about it. */
export type SharedBy = 'link' | 'shortLink';

const list = (parts: string[]) =>
  parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? '');

function Banner({ tripId, via }: { tripId: string; via: SharedBy }) {
  const trip = useTrip(tripId);
  if (!trip) return null;
  const included = includedPrivately(trip);
  return (
    <section
      aria-label="About this shared trip"
      className="mx-3 mt-3 flex gap-3 rounded-xl border border-info/30 bg-info-subtle p-3.5 text-sm sm:mx-4 sm:mt-4"
    >
      <Users aria-hidden="true" className="mt-0.5 size-4.5 shrink-0 text-info" />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="font-semibold">
          {via === 'link'
            ? 'Anyone with this link can read it'
            : 'Anyone with the link can read it, until the sender turns it off'}
        </p>
        <p>
          {via === 'link'
            ? 'The plan travels inside the link, so later changes by the sender do not show.'
            : 'It changes only when the sender updates the link.'}{' '}
          Nothing is saved on this device unless you save a copy.
        </p>
        {included.length > 0 ? <p>The sender included {list(included)}.</p> : null}
      </div>
    </section>
  );
}

function Header({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  const [, navigate] = useLocation();
  const saved = useTripsStore((s) => {
    const id = s.ephemeralSources[tripId]?.adoptedAs;
    return id && Object.hasOwn(s.trips, id) ? id : null;
  });
  if (!trip) return null;
  const facts = [trip.destination, formatTripDates(trip), countLabel(trip.travelers ?? 1, 'traveler')];

  const save = () => {
    const id = useTripsStore.getState().adoptTrip(tripId);
    if (!id) return;
    toast.success('Saved to My trips');
    navigate(`/trip/${id}`);
  };

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
      <div className="min-w-0 flex-1 basis-40 md:basis-52">
        <div className="flex min-w-0 items-center gap-2">
          <h1 tabIndex={-1} className="truncate text-heading">
            {tripName(trip)}
          </h1>
          <Badge className="shrink-0">View only</Badge>
        </div>
        <p className="truncate text-caption text-muted-foreground">{facts.filter(Boolean).join(' · ')}</p>
      </div>
      {/* On phones these take their own row, and the export button stays beside the name. */}
      <div className="flex flex-wrap items-center gap-1.5 max-md:order-last max-md:basis-full max-md:pb-1">
        {saved ? (
          <LinkButton to={`/trip/${saved}`} size="sm">
            Open your copy
          </LinkButton>
        ) : (
          <Button size="sm" onClick={save}>
            Save a copy to my trips
          </Button>
        )}
        <LinkButton to="/plan" size="sm" variant="outline">
          Plan my own
        </LinkButton>
      </div>
      <ExportMenu tripId={tripId} />
    </div>
  );
}

function Workspace({ tripId, via }: { tripId: string; via: SharedBy }) {
  const trip = useTrip(tripId);
  const mapVisible = useUiStore((s) => s.mapVisible);
  useLegSync(tripId);
  useTripHydration(tripId);
  useDocumentTitle(trip ? `${tripName(trip)} (shared)` : null);
  return (
    <>
      <TripWorkspaceLayout
        backHref="/"
        backLabel="Back to Cicerone"
        header={
          <RegionBoundary name="The trip header">
            <Header tripId={tripId} />
          </RegionBoundary>
        }
        itinerary={
          <RegionBoundary name="The plan">
            <Banner tripId={tripId} via={via} />
            <ItineraryWorkspace tripId={tripId} readOnly />
          </RegionBoundary>
        }
        map={
          <RegionBoundary name="The map">
            <TripMap tripId={tripId} readOnly />
          </RegionBoundary>
        }
        mapHidden={!mapVisible}
        onMapHiddenChange={(hidden) => useUiStore.getState().setMapVisible(!hidden)}
      />
      <RegionBoundary name="Place details">
        <PlaceDetailsPanel tripId={tripId} />
      </RegionBoundary>
    </>
  );
}

export function SharedTripView({ tripId, via }: { tripId: string; via: SharedBy }) {
  // Selection and pending requests belong to one trip: hand them over before anything reads them.
  return useTripView(tripId) ? <Workspace tripId={tripId} via={via} /> : null;
}
