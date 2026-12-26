/**
 * The trip as it happens. Everything here is worked out from the trip stored on the device, so it
 * opens without a connection; live extras (weather, nearby places, hours) are added when there is one.
 */

import { useDocumentTitle } from '../../components/ui/hooks/useDocumentTitle.ts';
import { ArrowLeft, CalendarDays } from 'lucide-react';
import { useMemo } from 'react';
import { PageHeader, Page } from '../../app/layout/Page.tsx';
import { Callout, EmptyState, LinkButton } from '../../components/ui/index.ts';
import { useNow } from '../../lib/hooks/useNow.ts';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTrip, useTripMeta } from '../../lib/stores/trips.ts';
import { useTripHydration } from '../../lib/trip/hydrate.ts';
import { effectivePreferences } from '../../lib/trip/itinerary.ts';
import { tripName } from '../../lib/trip/labels.ts';
import { useLegSync } from '../../lib/trip/legSync.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { AfterTrip } from './AfterTrip.tsx';
import { BeforeTrip } from './BeforeTrip.tsx';
import { tripClock, wallTime, zoneDifference } from './clock.ts';
import { todayView } from './dayModel.ts';
import { DuringTrip } from './DuringTrip.tsx';
import { useBookedIds, useDoneIds, useTodayStore } from './store.ts';

/** How often the clock is read again. */
const TICK_MS = 20_000;

export function TodayPage({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  return trip ? <Today tripId={tripId} trip={trip} /> : null;
}

function Today({ tripId, trip }: { tripId: string; trip: Itinerary }) {
  const readOnly = useTripMeta(tripId)?.ephemeral === true;
  // Travel times and opening hours for leave-by and re-timing, as in the planner. A longer journey
  // means leaving earlier: on the day itself no stop, let alone a booked one, moves by itself.
  useLegSync(tripId, { keepTimes: true });
  useTripHydration(tripId);
  const now = useNow(TICK_MS);
  const online = useOnlineStatus();
  const done = useDoneIds(tripId);
  const booked = useBookedIds(tripId);
  const unsaved = useTodayStore((s) => s.unsaved);
  const profilePreferences = useProfileStore((s) => s.profile.preferences);
  const preferences = useMemo(
    () => effectivePreferences(trip, profilePreferences),
    [trip, profilePreferences],
  );

  const clock = tripClock(trip.timeZone, now);
  const view = todayView(trip, clock, done);
  const heading = view.phase === 'before' ? 'Getting ready' : view.phase === 'after' ? 'Trip recap' : 'Today';
  useDocumentTitle(`${heading} · ${tripName(trip)}`);
  const elsewhere = clock.zoneKnown && zoneDifference(clock.zone, clock.deviceZone, now) !== 0;

  return (
    <Page width={view.phase === 'during' ? 'default' : 'narrow'} className="gap-5 sm:gap-6">
      <PageHeader
        title={heading}
        eyebrow={tripName(trip)}
        description={`${formatDate(clock.date, undefined, { weekday: 'long', month: 'long', day: 'numeric' })}, ${clock.time} local time`}
        actions={
          <LinkButton to={`/trip/${tripId}`} variant="outline" leadingIcon={<ArrowLeft aria-hidden="true" />}>
            Back to the plan
          </LinkButton>
        }
      />

      {!online ? (
        <Callout tone="info" live>
          Offline: your plan, times, addresses and notes are all here. Weather, nearby places, opening hours
          and new travel times need a connection.
        </Callout>
      ) : null}
      {elsewhere && view.phase === 'during' ? (
        <p className="text-sm text-muted-foreground">
          Times are local to {trip.destination} ({clock.zone.replace(/_/g, ' ')}). On your device it is{' '}
          {wallTime(now, clock.deviceZone)}.
        </p>
      ) : null}
      {!clock.zoneKnown && view.phase === 'during' ? (
        <p className="text-sm text-muted-foreground">
          This trip has no time zone, so the clock of this device is used.
        </p>
      ) : null}
      {unsaved ? (
        <Callout tone="warning" title="Ticks are not being saved">
          This browser is not allowing data to be saved, so what you tick off here is lost on reload.
        </Callout>
      ) : null}

      {view.phase === 'empty' ? (
        <EmptyState
          icon={<CalendarDays />}
          title="This trip has no days yet"
          description="Add days to the plan and they show up here."
          action={<LinkButton to={`/trip/${tripId}`}>Open the plan</LinkButton>}
        />
      ) : view.phase === 'before' ? (
        <BeforeTrip tripId={tripId} trip={trip} daysUntil={view.daysUntil} booked={booked} />
      ) : view.phase === 'after' ? (
        <AfterTrip trip={trip} done={done} />
      ) : (
        <DuringTrip
          tripId={tripId}
          trip={trip}
          view={view}
          clock={clock}
          done={done}
          booked={booked}
          preferences={preferences}
          readOnly={readOnly}
        />
      )}
    </Page>
  );
}
