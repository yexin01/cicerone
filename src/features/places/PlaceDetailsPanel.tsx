import { useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { Badge, Callout, ErrorState, Sheet, Skeleton, useIsMobile } from '../../components/ui/index.ts';
import { usePlaceDetails } from '../../lib/api/queries.ts';
import { editWithUndo } from '../../components/trip/undo.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';
import { useTrip, useTripMeta } from '../../lib/stores/trips.ts';
import { useUiStore, type DetailsTarget } from '../../lib/stores/ui.ts';
import { useActivityCheck } from '../../lib/trip/hydrate.ts';
import { slotOnDay } from '../../lib/trip/placing.ts';
import { allStops, findStop, type Stop } from '../../lib/trip/selectors.ts';
import { timelineStarts } from '../../../shared/engine/schedule.ts';
import { activityMapPoint, type MapPoint } from '../../../shared/links.ts';
import type { PlaceDetails, PlaceRef } from '../../../shared/schemas.ts';
import { AlternativesDialog } from '../trip-tools/index.ts';
import { PlaceFacts, PlaceHeadline } from './ApiPlaceDetails.tsx';
import { GooglePlace } from './GooglePlace.tsx';
import { MatchPlace } from './MatchPlace.tsx';
import { PlaceActions } from './PlaceActions.tsx';
import { PlanContext } from './PlanContext.tsx';
import { activityFromPlace } from './activityFromPlace.ts';
import { wordsOfResult } from './nearby.ts';
import { addToDay } from './planActions.ts';

/** Stops of these kinds need no place: a free afternoon is not a lookup that failed. */
const PLACELESS = new Set(['transport', 'logistics', 'blocked']);

/** Shows what the ui store's `detailsTarget` points at. */
export function PlaceDetailsPanel({ tripId }: { tripId?: string }) {
  const target = useUiStore((s) => s.detailsTarget);
  const close = useUiStore((s) => s.closeDetails);
  const phone = useIsMobile();
  const trip = useTrip(tripId);
  const [swapping, setSwapping] = useState<string | null>(null);
  const stop = trip && target?.activityId ? findStop(trip, target.activityId) : undefined;

  return (
    <>
      {target ? (
        <Sheet
          open
          onOpenChange={(open) => {
            if (!open) close();
          }}
          title={stop?.activity.title ?? target.name ?? 'Place details'}
          side={phone ? 'bottom' : 'right'}
        >
          <Details
            key={`${target.activityId ?? ''}:${target.place?.id ?? ''}`}
            target={target}
            tripId={tripId}
            onFindAlternatives={setSwapping}
          />
        </Sheet>
      ) : null}
      {swapping && tripId ? (
        <AlternativesDialog
          tripId={tripId}
          activityId={swapping}
          open
          onOpenChange={(open) => {
            if (!open) setSwapping(null);
          }}
        />
      ) : null}
    </>
  );
}

/** The place as map links need it: the stop when there is one, else what is known about the place. */
function mapPoint(
  stop: Stop | undefined,
  ref: PlaceRef | undefined,
  name: string,
  details: PlaceDetails | undefined,
  city: string | undefined,
): MapPoint {
  const located = stop ? activityMapPoint(stop.activity, city) : null;
  if (located) return located;
  const coordinates = details?.location;
  return {
    // without a position, a map has only words to go on: the name, then where it is said to be
    name: coordinates ? name : [name, stop?.activity.location || city].filter(Boolean).join(', '),
    ...(coordinates ? { coordinates } : {}),
    ...(ref?.provider === 'google' ? { placeId: ref.id } : {}),
  };
}

function Details({
  target,
  tripId,
  onFindAlternatives,
}: {
  target: DetailsTarget;
  tripId: string | undefined;
  onFindAlternatives: (activityId: string) => void;
}) {
  const trip = useTrip(tripId);
  // A shared trip is read, not planned.
  const readOnly = useTripMeta(tripId)?.ephemeral === true;
  const [path, navigate] = useLocation();
  const online = useOnlineStatus();
  const planRef = useRef<HTMLElement>(null);
  const stop = trip && target.activityId ? findStop(trip, target.activityId) : undefined;
  const check = useActivityCheck(tripId, target.activityId ?? '');
  const day = stop ? trip?.days.find((d) => d.dayNumber === stop.dayNumber) : undefined;
  const startMin = day && stop ? (timelineStarts(day.activities)[stop.index] ?? null) : null;
  // The stop says what it is tied to now; a place that is no stop comes with the request.
  const ref = stop ? stop.activity.place : target.place;
  const forDate = stop?.date ?? target.forDate;
  const name = stop?.activity.title ?? target.name ?? '';
  const { status, placeDetailsUi, googleMaps } = useCapabilities();
  const google = ref?.provider === 'google';
  // Under some billing terms only Google's own component may show Google's details.
  const googleOnly = google && placeDetailsUi === 'google_ui_kit';
  // Which of the two applies is not known until the server has said so.
  const waiting = google && status === 'loading';
  const query = usePlaceDetails(ref && !googleOnly && !waiting ? ref : null, {
    ...(forDate ? { forDate } : {}),
    ...(name ? { name } : {}),
  });
  const details = googleOnly ? undefined : query.data;
  const days = trip?.days ?? [];
  const canPlan = Boolean(trip && tripId) && !readOnly;

  const addTo =
    canPlan && !stop && ref && trip && tripId
      ? {
          days,
          onPick: (dayNumber: number) => {
            const summary = details ?? { ...ref, name: target.name ?? '' };
            // In full mode a Google name may be what we were handed: it is not copied into a stop.
            const own = googleOnly ? wordsOfResult(target.name ?? '') : '';
            addToDay(trip, tripId, dayNumber, activityFromPlace(summary, own));
          },
        }
      : undefined;

  const moveTo =
    canPlan && stop && tripId
      ? {
          days: days.filter((day) => day.dayNumber !== stop.dayNumber),
          onPick: (toDayNumber: number) => {
            const label = `Move ${stop.activity.title} to day ${toDayNumber}`;
            const target = days.find((day) => day.dayNumber === toDayNumber);
            const toIndex = target && slotOnDay(target, stop.activity, trip?.preferences);
            const op = { op: 'move_activity' as const, activityId: stop.activity.id, toDayNumber };
            editWithUndo(tripId, [{ ...op, ...(toIndex === undefined ? {} : { toIndex }) }], {
              label,
              title: `Moved to day ${toDayNumber}`,
            });
          },
        }
      : undefined;

  const ask =
    canPlan && stop
      ? () => {
          const ui = useUiStore.getState();
          ui.closeDetails();
          ui.askAssistant({ activityId: stop.activity.id, text: `Tell me about ${name}.` });
          // The assistant lives in the trip workspace; from "Today" that means going there.
          if (path !== `/trip/${tripId}`) navigate(`/trip/${tripId}`);
        }
      : undefined;

  const unmatched =
    stop !== undefined &&
    !ref &&
    (stop.activity.verification === 'unverified' || !PLACELESS.has(stop.activity.type));
  const ambiguous = stop !== undefined && ref !== undefined && stop.activity.verification === 'ambiguous';
  // So that a place found elsewhere is not added a second time without knowing.
  const plannedOn =
    !stop && ref && trip
      ? [...new Set(allStops(trip).flatMap((s) => (s.activity.place?.id === ref.id ? s.dayNumber : [])))]
      : [];

  return (
    <div className="flex flex-col gap-4 text-sm">
      {(unmatched || ambiguous) && canPlan && trip && tripId && stop ? (
        <MatchPlace
          key={ref?.id ?? 'unmatched'}
          tripId={tripId}
          trip={trip}
          stop={stop}
          ambiguous={ambiguous}
          // the box goes away: keep focus inside the panel
          onMatched={() => requestAnimationFrame(() => planRef.current?.focus())}
        />
      ) : unmatched ? (
        <Callout tone="info">We could not match this to a real place, so there are no live details.</Callout>
      ) : null}

      {details ? <PlaceHeadline details={details} timeZone={trip?.timeZone} /> : null}

      {plannedOn.length > 0 ? (
        <p>
          <Badge tone="info">In your plan: day {plannedOn.join(' and ')}</Badge>
        </p>
      ) : null}

      {stop ? (
        <PlanContext
          ref={planRef}
          stop={stop}
          startMin={startMin}
          hours={details?.openingHours}
          check={check}
        />
      ) : null}

      <PlaceActions
        point={mapPoint(stop, ref, name || (details?.name ?? ''), details, trip?.destination)}
        addTo={addTo}
        moveTo={moveTo}
        onFindAlternatives={
          canPlan && stop && !PLACELESS.has(stop.activity.type)
            ? () => onFindAlternatives(stop.activity.id)
            : undefined
        }
        onAsk={ask}
      />

      {!ref ? null : googleOnly ? (
        googleMaps ? (
          <GooglePlace apiKey={googleMaps.browserKey} placeId={ref.id} label={name} variant="full" />
        ) : null
      ) : details ? (
        <PlaceFacts
          details={details}
          date={forDate}
          timeZone={trip?.timeZone}
          updatedAt={query.dataUpdatedAt}
          alreadySaid={stop?.activity.description}
        />
      ) : query.isError ? (
        <ErrorState
          compact
          title="Details unavailable"
          message={query.error.message}
          onRetry={() => void query.refetch()}
        />
      ) : !online ? (
        <Callout tone="info">You are offline. Hours and other details will load when you reconnect.</Callout>
      ) : (
        <div role="status" className="flex flex-col gap-3">
          <span className="sr-only">Loading place details</span>
          <Skeleton className="h-44 w-full" />
          <Skeleton lines={4} />
        </div>
      )}
    </div>
  );
}
