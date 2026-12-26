/** A day of the trip, laid out for one thumb: now, next, change of plans, then the rest. */

import { CalendarCheck, MessageSquare, TimerReset, Undo2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useLocation } from 'wouter';
import { Button, toast } from '../../components/ui/index.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { useDistanceUnits, useUiStore } from '../../lib/stores/ui.ts';
import { locatedStops } from '../../lib/trip/selectors.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import type { Itinerary, TravelPreferences } from '../../../shared/schemas.ts';
import { applyChange, isLatest, undoChange, type Change } from './actions.ts';
import type { TripClock } from './clock.ts';
import { dayStops, followingDay, nowAndNext, type DayStop, type TodayView } from './dayModel.ts';
import { clockText } from './format.ts';
import { travelTo } from './leave.ts';
import { NearMe } from './NearMe.tsx';
import { NextCard, NowCard } from './NowNext.tsx';
import { RetimeSheet, type RetimeStart } from './RetimeSheet.tsx';
import { StayCard } from './StayCard.tsx';
import { useTodayStore } from './store.ts';
import { Timeline } from './Timeline.tsx';
import { useTodayLocation } from './useTodayLocation.ts';
import { WeatherNow } from './WeatherNow.tsx';
import { WrapUpDialog } from './WrapUpDialog.tsx';

export function DuringTrip({
  tripId,
  trip,
  view,
  clock,
  done,
  booked,
  preferences,
  readOnly,
}: {
  tripId: string;
  trip: Itinerary;
  view: Extract<TodayView, { phase: 'during' }>;
  clock: TripClock;
  done: ReadonlySet<string>;
  booked: ReadonlySet<string>;
  preferences: TravelPreferences;
  readOnly: boolean;
}) {
  const { day, date, nowMin, carriedOver } = view;
  const units = useDistanceUnits();
  const location = useTodayLocation();
  const [, navigate] = useLocation();
  const [retime, setRetime] = useState<RetimeStart | null>(null);
  const [wrappingUp, setWrappingUp] = useState(false);
  const [change, setChange] = useState<Change | null>(null);
  // Re-read on every edit, so that the undo offer disappears once something else has changed.
  useTripsStore((s) => s.versions[tripId]?.rev);

  const stops = useMemo(() => (day ? dayStops(day, nowMin, done, booked) : []), [day, nowMin, done, booked]);
  const { current, next } = nowAndNext(stops);
  const city = day?.city ?? trip.destination;
  const travel = next ? travelTo({ stops, next, itinerary: trip, here: location.here, preferences }) : null;
  const following = day ? followingDay(trip, day.dayNumber) : trip.days.find((d) => d.date > date);
  const firstThen = following?.activities[0];

  const around =
    current?.activity.coordinates !== undefined
      ? current
      : next?.activity.coordinates !== undefined
        ? next
        : [...stops].reverse().find((s) => s.activity.coordinates);
  const anchor = around?.activity.coordinates
    ? { name: around.activity.title, at: around.activity.coordinates }
    : trip.center
      ? { name: city, at: trip.center }
      : undefined;
  const weatherAt = anchor?.at ?? locatedStops(trip)[0]?.activity.coordinates;

  const setDone = (stop: DayStop, value: boolean) =>
    useTodayStore.getState().setDone(tripId, stop.activity.id, value);
  const markDone = (stop: DayStop) => {
    setDone(stop, true);
    toast.success(`Done: ${stop.activity.title}.`, {
      action: { label: 'Undo', onClick: () => setDone(stop, false) },
    });
  };
  const skip = (stop: DayStop) => {
    const made = applyChange(
      tripId,
      [{ op: 'remove_activity', activityId: stop.activity.id }],
      'Skip a stop',
      `Skipped ${stop.activity.title}.`,
    );
    if (made) setChange(made);
  };
  const noteCost = (stop: DayStop, amount: number | null) => {
    const made = applyChange(
      tripId,
      [{ op: 'update_activity', activityId: stop.activity.id, patch: { actualCost: amount } }],
      amount === null ? 'Remove a cost' : 'Note a cost',
      `${amount === null ? 'Removed' : 'Noted'} what you spent at ${stop.activity.title}.`,
    );
    if (made) setChange(made);
  };

  const askToRework = () => {
    const left = stops.filter((s) => s.status !== 'done' && s.end > nowMin);
    const plan = left.map((s) => `${clockText(s.start)} ${s.activity.title}`).join('; ');
    useUiStore.getState().askAssistant({
      text: `It is ${clock.time} on ${formatDate(date)} in ${city}. ${
        plan ? `Still planned today: ${plan}. ` : 'Nothing else is planned today. '
      }Please rework the rest of today.`,
      ...(day ? { dayNumber: day.dayNumber } : {}),
      autoSend: false,
    });
    navigate(`/trip/${tripId}`);
  };

  const openStops = stops.filter((s) => s.status !== 'done');
  const offerUndo = change !== null && isLatest(change);

  return (
    <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] lg:items-start">
      <div className="flex min-w-0 flex-col gap-4">
        {carriedOver ? (
          <p className="rounded-lg bg-info-subtle px-3 py-2 text-sm">
            It is past midnight, and the plan for {formatDate(date)} is still on.
          </p>
        ) : null}
        <NowCard
          tripId={tripId}
          trip={trip}
          city={city}
          date={date}
          clock={clock}
          booked={booked}
          current={current}
          stops={stops}
          next={next}
          nowMin={nowMin}
          onDone={markDone}
        />
        <NextCard
          tripId={tripId}
          trip={trip}
          city={city}
          date={date}
          clock={clock}
          booked={booked}
          next={next}
          travel={travel}
          units={units}
          laterDay={
            following && firstThen
              ? { date: following.date, title: firstThen.title, time: firstThen.time }
              : undefined
          }
          onRunningLate={
            readOnly
              ? undefined
              : (minutes) => setRetime({ kind: 'late', delayMinutes: Math.ceil(minutes / 5) * 5 })
          }
        />

        {!readOnly && day ? (
          <div
            role="group"
            aria-label="Change of plans"
            className="flex flex-col gap-2 sm:flex-row sm:flex-wrap"
          >
            <Button
              variant="outline"
              leadingIcon={<TimerReset aria-hidden="true" />}
              aria-disabled={openStops.length === 0 || undefined}
              className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              onClick={() => {
                if (openStops.length > 0) setRetime({ kind: 'late', delayMinutes: 30 });
              }}
            >
              Running late or changed plans
            </Button>
            <Button
              variant="outline"
              leadingIcon={<CalendarCheck aria-hidden="true" />}
              aria-disabled={openStops.length === 0 || undefined}
              className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              onClick={() => setWrappingUp(openStops.length > 0)}
            >
              I'm done for today
            </Button>
            <Button variant="ghost" leadingIcon={<MessageSquare aria-hidden="true" />} onClick={askToRework}>
              Ask Cicerone to rework the rest of today
            </Button>
          </div>
        ) : null}

        <WeatherNow at={weatherAt} date={clock.date} minutes={clock.minutes} />

        {offerUndo ? (
          <p
            role="status"
            className="flex items-center justify-between gap-3 rounded-lg bg-muted px-3 py-1.5 text-sm"
          >
            <span>Last change: {change.label}.</span>
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={<Undo2 aria-hidden="true" />}
              onClick={() => {
                if (undoChange(change)) setChange(null);
              }}
            >
              Undo change
            </Button>
          </p>
        ) : null}

        {day ? (
          <section aria-labelledby="today-plan" className="flex flex-col gap-1">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border pb-2">
              <h2 id="today-plan">{carriedOver ? "Last night's plan" : "Today's plan"}</h2>
              <p className="tabular text-sm text-muted-foreground">
                Day {day.dayNumber} · {stops.length - openStops.length} of {stops.length} done
              </p>
            </div>
            {stops.length === 0 ? (
              <p className="py-3 text-muted-foreground">No stops on this day.</p>
            ) : (
              <Timeline
                stops={stops}
                date={date}
                currency={trip.currency}
                readOnly={readOnly}
                onDone={setDone}
                onSkip={skip}
                onCost={noteCost}
              />
            )}
          </section>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-col gap-4">
        <NearMe
          tripId={tripId}
          trip={trip}
          dayNumber={day?.dayNumber}
          anchor={anchor}
          freeFrom={Math.max(nowMin, current?.end ?? nowMin)}
          booked={booked}
          preferences={preferences}
          location={location}
          readOnly={readOnly}
          onApplied={setChange}
        />
        <StayCard trip={trip} arrivalDay={date === view.start} departureDay={date === view.end} />
      </div>

      {retime && day ? (
        <RetimeSheet
          tripId={tripId}
          trip={trip}
          dayNumber={day.dayNumber}
          date={date}
          nowMin={nowMin}
          stops={stops}
          initial={retime}
          done={done}
          booked={booked}
          preferences={preferences}
          onClose={() => setRetime(null)}
          onApplied={setChange}
          onAskAssistant={() => {
            setRetime(null);
            askToRework();
          }}
        />
      ) : null}
      {wrappingUp && day ? (
        <WrapUpDialog
          tripId={tripId}
          trip={trip}
          dayNumber={day.dayNumber}
          stops={stops}
          booked={booked}
          preferences={preferences}
          onClose={() => setWrappingUp(false)}
          onApplied={setChange}
        />
      ) : null}
    </div>
  );
}
