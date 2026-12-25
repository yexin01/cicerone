// Walking-skeleton version: the sharing workstream (U7a) replaces this file and keeps the props.
import { Link2Off } from 'lucide-react';
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { useLocation } from 'wouter';
import { Page, PageHeader } from '../../app/layout/Page.tsx';
import { RegionBoundary } from '../../app/trip/RegionBoundary.tsx';
import {
  Button,
  EmptyState,
  LinkButton,
  LoadingBlock,
  toast,
  useDocumentTitle,
} from '../../components/ui/index.ts';
import { useLegSync } from '../../lib/trip/legSync.ts';
import { useTripHydration } from '../../lib/trip/hydrate.ts';
import { useTrip, useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { formatTripDates, tripName } from '../../lib/trip/labels.ts';
import { decodeSharePayload } from '../../../shared/share.ts';
import { ItineraryWorkspace } from '../itinerary/index.ts';
import { TripMap } from '../map/index.ts';
import { PlaceDetailsPanel } from '../places/index.ts';
import { useShareBackend } from './shareBackend.ts';

const onHashChange = (listener: () => void) => {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
};
const readHash = () => window.location.hash.slice(1);

type Opened = { source: string; tripId: string | null };

export function SharedTripPage({ token }: { token?: string }) {
  const hash = useSyncExternalStore(onHashChange, readHash);
  const backend = useShareBackend();
  const source = token === undefined ? hash : token;
  const [opened, setOpened] = useState<Opened | null>(null);
  const waiting = token !== undefined && !backend;

  useEffect(() => {
    if (waiting) return;
    let current = true;
    const load = async () => {
      const itinerary = token === undefined ? decodeSharePayload(hash) : await backend?.get(token);
      if (!current) return;
      const tripId = itinerary ? useTripsStore.getState().openEphemeralTrip(itinerary) : null;
      setOpened({ source, tripId });
    };
    load().catch(() => {
      if (current) setOpened({ source, tripId: null });
    });
    return () => {
      current = false;
    };
  }, [waiting, token, hash, backend, source]);

  if (waiting) return <Broken />;
  if (opened?.source !== source) return <LoadingBlock label="Opening the shared trip" />;
  if (!opened.tripId) return <Broken />;
  return <Shared key={opened.tripId} tripId={opened.tripId} />;
}

function Broken() {
  return (
    <Page width="narrow">
      <PageHeader eyebrow="Shared with you" title="This link does not open a trip" />
      <EmptyState
        icon={<Link2Off />}
        title="Nothing to show"
        description="The link may be incomplete. Ask the sender to copy the whole of it."
        action={<LinkButton to="/plan">Plan a trip of your own</LinkButton>}
      />
    </Page>
  );
}

function Shared({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  const [, navigate] = useLocation();
  const shown = useUiStore((s) => s.tripId === tripId);
  // Selection and pending requests belong to one trip; drop another trip's before any child reads them.
  useLayoutEffect(() => useUiStore.getState().resetForTrip(tripId), [tripId]);
  useLegSync(tripId);
  useTripHydration(tripId);
  useDocumentTitle(trip ? `${tripName(trip)} (shared)` : null);
  if (!trip || !shown) return null;

  const save = () => {
    const id = useTripsStore.getState().adoptTrip(tripId);
    if (!id) return;
    toast.success('Saved to My trips');
    navigate(`/trip/${id}`);
  };

  return (
    <Page width="wide">
      <PageHeader
        eyebrow="Shared with you"
        title={tripName(trip)}
        description={[trip.destination, formatTripDates(trip), 'Read-only'].filter(Boolean).join(' · ')}
        actions={
          <>
            <Button onClick={save}>Save a copy to my trips</Button>
            <LinkButton to="/plan" variant="outline">
              Plan my own
            </LinkButton>
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <div className="isolate h-72 overflow-hidden rounded-xl border border-border lg:sticky lg:top-4 lg:order-2 lg:h-[calc(100dvh-7rem)]">
          <RegionBoundary name="The map">
            <TripMap tripId={tripId} readOnly />
          </RegionBoundary>
        </div>
        <div className="min-w-0">
          <RegionBoundary name="The plan">
            <ItineraryWorkspace tripId={tripId} readOnly />
          </RegionBoundary>
        </div>
      </div>
      <RegionBoundary name="Place details">
        <PlaceDetailsPanel tripId={tripId} />
      </RegionBoundary>
    </Page>
  );
}
