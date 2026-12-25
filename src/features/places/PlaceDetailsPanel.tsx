// Walking-skeleton version: the places workstream (U2b) replaces this file and keeps the props.
import { MapPin, MessageCircle } from 'lucide-react';
import { useLocation } from 'wouter';
import {
  Button,
  Callout,
  ErrorState,
  ExternalLink,
  LoadingBlock,
  Sheet,
  buttonClass,
  useIsMobile,
} from '../../components/ui/index.ts';
import { usePlaceDetails } from '../../lib/api/queries.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useTrip, useTripMeta } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import type { DetailsTarget } from '../../lib/stores/ui.ts';
import { findStop } from '../../lib/trip/selectors.ts';
import { describeHoursForDate } from '../../../shared/engine/hours.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import { formatDuration } from '../../../shared/format.ts';
import { googleMapsPlaceUrl } from '../../../shared/links.ts';

/** Shows what the ui store's `detailsTarget` points at. */
export function PlaceDetailsPanel({ tripId }: { tripId?: string }) {
  const target = useUiStore((s) => s.detailsTarget);
  const close = useUiStore((s) => s.closeDetails);
  const phone = useIsMobile();
  if (!target) return null;
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={target.name ?? 'Place details'}
      side={phone ? 'bottom' : 'right'}
    >
      <Details key={`${target.activityId ?? ''}:${target.place?.id ?? ''}`} target={target} tripId={tripId} />
    </Sheet>
  );
}

function Details({ target, tripId }: { target: DetailsTarget; tripId: string | undefined }) {
  const trip = useTrip(tripId);
  // A shared trip has no assistant: it is read, not planned.
  const canAsk = useTripMeta(tripId)?.ephemeral !== true;
  const [path, navigate] = useLocation();
  const stop = trip && target.activityId ? findStop(trip, target.activityId) : undefined;
  const ref = target.place ?? stop?.activity.place;
  const forDate = target.forDate ?? stop?.date;
  const name = target.name ?? stop?.activity.title ?? '';
  const { placeDetailsUi } = useCapabilities();
  // In the European Economic Area Google's details may only be shown by Google's own component.
  const googleComponentOnly = placeDetailsUi === 'google_ui_kit' && ref?.provider === 'google';
  const query = usePlaceDetails(ref && !googleComponentOnly ? ref : null, {
    ...(forDate ? { forDate } : {}),
    ...(name ? { name } : {}),
  });
  const details = query.data;
  const mapsUrl = googleMapsPlaceUrl({
    name: name || (details?.name ?? ''),
    ...(stop?.activity.coordinates ? { coordinates: stop.activity.coordinates } : {}),
    ...(ref?.provider === 'google' ? { placeId: ref.id } : {}),
  });

  return (
    <div className="flex flex-col gap-4 text-sm">
      {stop ? (
        <section aria-label="In your plan" className="rounded-lg bg-muted p-3">
          <p className="font-semibold">
            Day {stop.dayNumber}, {formatDate(stop.date)} at{' '}
            <span className="tabular">{stop.activity.time}</span> for{' '}
            {formatDuration(stop.activity.durationMinutes)}
          </p>
          {stop.activity.description ? <p className="mt-1">{stop.activity.description}</p> : null}
        </section>
      ) : null}

      {googleComponentOnly ? (
        <Callout tone="info" title="Shown by Google">
          Details for this place come from Google's own component, which is not part of this preview yet. Open
          it in Google Maps for hours and reviews.
        </Callout>
      ) : !ref ? (
        <Callout tone="info">
          This stop is not matched to a real place yet, so there are no live details for it.
        </Callout>
      ) : query.isPending ? (
        <LoadingBlock label="Loading place details" />
      ) : query.isError ? (
        <ErrorState
          compact
          title="Details unavailable"
          message={query.error.message}
          onRetry={() => void query.refetch()}
        />
      ) : details ? (
        <div className="flex flex-col gap-2">
          {details.primaryTypeLabel ? (
            <p className="text-muted-foreground">{details.primaryTypeLabel}</p>
          ) : null}
          {details.editorialSummary ? <p>{details.editorialSummary}</p> : null}
          {details.address ? <p>{details.address}</p> : null}
          {forDate ? (
            <p>
              <span className="font-semibold">{formatDate(forDate)}: </span>
              {describeHoursForDate(details.openingHours, forDate)}
            </p>
          ) : null}
          {details.phone ? <p className="tabular">{details.phone}</p> : null}
          {details.websiteUri ? (
            <p>
              <ExternalLink href={details.websiteUri} showHost>
                Website
              </ExternalLink>
            </p>
          ) : null}
          {details.attributions?.length ? (
            <p className="text-xs text-muted-foreground">{details.attributions.join(' · ')}</p>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <ExternalLink href={mapsUrl} plain className={buttonClass({ variant: 'outline', size: 'sm' })}>
          <MapPin aria-hidden="true" className="size-4" />
          Open in Google Maps
        </ExternalLink>
        {stop && canAsk ? (
          <Button
            variant="outline"
            size="sm"
            leadingIcon={<MessageCircle aria-hidden="true" className="size-4" />}
            onClick={() => {
              const ui = useUiStore.getState();
              ui.closeDetails();
              ui.askAssistant({ activityId: stop.activity.id, text: `Tell me about ${name}.` });
              // The assistant lives in the trip workspace; from "Today" that means going there.
              if (path !== `/trip/${tripId}`) navigate(`/trip/${tripId}`);
            }}
          >
            Ask Cicerone
          </Button>
        ) : null}
      </div>
    </div>
  );
}
