// Walking-skeleton version: the itinerary workstream (U1a) replaces this file and keeps the props.
import { Redo2, Undo2, WandSparkles } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import {
  Button,
  EmptyState,
  IconButton,
  ToggleChip,
  VisuallyHidden,
  dayColor,
  toast,
} from '../../components/ui/index.ts';
import { useLegSyncStore } from '../../lib/trip/legSync.ts';
import { useTrip, useTripHistory, useTripMeta, useTripsStore } from '../../lib/stores/trips.ts';
import { useDistanceUnits, useUiStore } from '../../lib/stores/ui.ts';
import { editTrip } from '../../lib/trip/signals.ts';
import { useTripWorkspace } from '../../app/trip/workspaceContext.ts';
import { AlternativesDialog, DayWeather, OptimizeDayButton, RefineDialog } from '../trip-tools/index.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import type { ItineraryOp } from '../../../shared/ops.ts';
import type { Activity, DayPlan } from '../../../shared/schemas.ts';
import { StopCard, type StopActions } from './StopCard.tsx';

export interface ItineraryWorkspaceProps {
  tripId: string;
  readOnly?: boolean;
}

export function ItineraryWorkspace({ tripId, readOnly = false }: ItineraryWorkspaceProps) {
  const trip = useTrip(tripId);
  const ephemeral = useTripMeta(tripId)?.ephemeral === true;
  const history = useTripHistory(tripId);
  const workspace = useTripWorkspace();
  const units = useDistanceUnits();
  const selectedDay = useUiStore((s) => s.selectedDayNumber);
  const selectedId = useUiStore((s) => s.selectedActivityId);
  const legStatus = useLegSyncStore((s) => s.byTrip[tripId]?.status);
  const [announcement, setAnnouncement] = useState('');
  const [alternativesFor, setAlternativesFor] = useState<string | null>(null);
  /** `null` = closed, `0` = the whole trip, else a day number. */
  const [refine, setRefine] = useState<number | null>(null);
  const [focusTarget, setFocusTarget] = useState<{ keys: string[] } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const editable = !readOnly && !ephemeral;
  // On a desktop or tablet workspace the trip header already has undo and redo.
  const ownHistoryButtons = editable && (workspace === null || workspace.mode === 'phone');

  // Editing moves or removes the stop that had focus: put it back on the closest thing left.
  useLayoutEffect(() => {
    if (!focusTarget) return;
    const candidates = [...(root.current?.querySelectorAll<HTMLElement>('[data-focus]') ?? [])];
    for (const key of focusTarget.keys) {
      const element = candidates.find((c) => c.dataset.focus === key && !c.matches(':disabled'));
      if (element) {
        element.focus();
        return;
      }
    }
  }, [focusTarget, trip]);

  // A stop picked on the map (or in a panel) scrolls into view in the list.
  useLayoutEffect(() => {
    if (!selectedId) return;
    const stop = [...(root.current?.querySelectorAll<HTMLElement>('[data-stop]') ?? [])].find(
      (c) => c.dataset.stop === selectedId,
    );
    stop?.scrollIntoView({ block: 'nearest' });
  }, [selectedId]);

  if (!trip) return null;
  const days = selectedDay === null ? trip.days : trip.days.filter((d) => d.dayNumber === selectedDay);
  const shownDays = days.length > 0 ? days : trip.days;

  const edit = (ops: ItineraryOp[], label: string): boolean => {
    const result = editTrip(tripId, ops, { label });
    if (!result?.applied) {
      toast.error(result?.errors[0]?.message ?? 'That change could not be made.');
      return false;
    }
    setAnnouncement(label);
    return true;
  };

  const actionsFor = (day: DayPlan): StopActions => ({
    move: (activity, step) => {
      const ids = day.activities.map((a) => a.id);
      const from = ids.indexOf(activity.id);
      const to = from + step;
      if (from < 0 || to < 0 || to >= ids.length) return;
      ids.splice(from, 1);
      ids.splice(to, 0, activity.id);
      if (
        edit([{ op: 'reorder_day', dayNumber: day.dayNumber, activityIds: ids }], `Move ${activity.title}`)
      ) {
        setAnnouncement(`Moved ${activity.title} to position ${to + 1} of ${ids.length}.`);
        const keys = [`up:${activity.id}`, `down:${activity.id}`];
        setFocusTarget({ keys: step < 0 ? keys : keys.reverse() });
      }
    },
    moveToDay: (activity, toDayNumber) => {
      if (
        edit(
          [{ op: 'move_activity', activityId: activity.id, toDayNumber }],
          `Move ${activity.title} to day ${toDayNumber}`,
        )
      ) {
        setFocusTarget({ keys: [`title:${activity.id}`, `day:${day.dayNumber}`] });
      }
    },
    remove: (activity) => {
      const index = day.activities.findIndex((a) => a.id === activity.id);
      const neighbour = day.activities[index + 1] ?? day.activities[index - 1];
      const label = `Remove ${activity.title}`;
      if (!edit([{ op: 'remove_activity', activityId: activity.id }], label)) return;
      setFocusTarget({ keys: [`title:${neighbour?.id ?? ''}`, `day:${day.dayNumber}`] });
      toast.success(`Removed ${activity.title}`, {
        action: {
          label: 'Undo',
          onClick: () => {
            const trips = useTripsStore.getState();
            // Only while it is still the last change: undo never takes back something newer.
            if (trips.lastUndoLabel(tripId) === label) trips.undo(tripId);
          },
        },
      });
    },
    update: (activity: Activity, patch, label) =>
      void edit([{ op: 'update_activity', activityId: activity.id, patch }], label),
    open: (activity) => {
      const ui = useUiStore.getState();
      ui.select(activity.id);
      ui.openDetails({
        activityId: activity.id,
        name: activity.title,
        forDate: day.date,
        ...(activity.place ? { place: activity.place } : {}),
      });
    },
    showOnMap: (activity) => {
      useUiStore.getState().focusOnMap(activity.id);
      workspace?.showMap();
    },
    alternatives: (activity) => setAlternativesFor(activity.id),
    ask: (activity) =>
      useUiStore.getState().askAssistant({
        activityId: activity.id,
        dayNumber: day.dayNumber,
        text: `About ${activity.title}: `,
      }),
  });

  const stepHistory = (direction: 'undo' | 'redo') => {
    const label = useTripsStore.getState()[direction](tripId);
    if (label) setAnnouncement(`${direction === 'undo' ? 'Undone' : 'Redone'}: ${label}`);
  };

  return (
    <div ref={root} className="flex flex-col gap-4 p-3 sm:p-4">
      <div role="status" className="sr-only">
        {announcement}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {trip.days.length > 1 ? (
          <div role="group" aria-label="Days shown" className="flex flex-wrap gap-2">
            <ToggleChip
              selected={selectedDay === null}
              onSelectedChange={() => useUiStore.getState().selectDay(null)}
              className="whitespace-nowrap"
            >
              All days
            </ToggleChip>
            {trip.days.map((day) => (
              <ToggleChip
                key={day.dayNumber}
                selected={selectedDay === day.dayNumber}
                onSelectedChange={(on) => useUiStore.getState().selectDay(on ? day.dayNumber : null)}
                className="whitespace-nowrap"
              >
                Day {day.dayNumber}
              </ToggleChip>
            ))}
          </div>
        ) : null}
        <div className="ml-auto flex items-center gap-1">
          {ownHistoryButtons ? (
            <>
              <IconButton label="Undo" disabled={!history.canUndo} onClick={() => stepHistory('undo')}>
                <Undo2 aria-hidden="true" />
              </IconButton>
              <IconButton label="Redo" disabled={!history.canRedo} onClick={() => stepHistory('redo')}>
                <Redo2 aria-hidden="true" />
              </IconButton>
            </>
          ) : null}
          {editable ? (
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<WandSparkles aria-hidden="true" className="size-4" />}
              onClick={() => setRefine(0)}
            >
              Re-plan trip
            </Button>
          ) : null}
        </div>
      </div>

      {trip.days.length === 0 ? (
        <EmptyState title="No days yet" description="This trip has no plan." />
      ) : null}

      {shownDays.map((day) => {
        const color = dayColor(day.dayNumber);
        const headingId = `day-${tripId}-${day.dayNumber}`;
        const actions = actionsFor(day);
        return (
          <section key={day.dayNumber} aria-labelledby={headingId} className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span
                aria-hidden="true"
                className="flex size-8 shrink-0 items-center justify-center rounded-full font-mono text-sm font-bold"
                style={{ backgroundColor: color.bg, color: color.fg }}
              >
                {day.dayNumber}
              </span>
              <div className="min-w-0 flex-1 basis-44">
                <h2
                  id={headingId}
                  data-focus={`day:${day.dayNumber}`}
                  tabIndex={-1}
                  className="text-subheading"
                >
                  <VisuallyHidden>Day {day.dayNumber}, </VisuallyHidden>
                  {formatDate(day.date)}
                </h2>
                {day.title ? <p className="text-caption text-muted-foreground">{day.title}</p> : null}
              </div>
              <DayWeather tripId={tripId} dayNumber={day.dayNumber} compact />
              {editable ? (
                <div className="flex gap-1">
                  <OptimizeDayButton tripId={tripId} dayNumber={day.dayNumber} />
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Re-plan day ${day.dayNumber}`}
                    onClick={() => setRefine(day.dayNumber)}
                  >
                    Re-plan
                  </Button>
                </div>
              ) : null}
            </div>
            {day.activities.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border-strong p-4 text-sm text-muted-foreground">
                Nothing planned yet.
              </p>
            ) : (
              <ol aria-label={`Day ${day.dayNumber} stops`} className="flex flex-col gap-2">
                {day.activities.map((activity, index) => (
                  <StopCard
                    key={activity.id}
                    activity={activity}
                    index={index}
                    count={day.activities.length}
                    currency={trip.currency}
                    units={units}
                    editable={editable}
                    selected={activity.id === selectedId}
                    travelPending={legStatus === 'syncing'}
                    otherDays={trip.days.map((d) => d.dayNumber).filter((n) => n !== day.dayNumber)}
                    actions={actions}
                  />
                ))}
              </ol>
            )}
          </section>
        );
      })}

      {alternativesFor ? (
        <AlternativesDialog
          tripId={tripId}
          activityId={alternativesFor}
          open
          onOpenChange={(open) => {
            if (!open) setAlternativesFor(null);
          }}
        />
      ) : null}
      {refine !== null ? (
        <RefineDialog
          tripId={tripId}
          {...(refine > 0 ? { dayNumber: refine } : {})}
          open
          onOpenChange={(open) => {
            if (!open) setRefine(null);
          }}
        />
      ) : null}
    </div>
  );
}
