/** The itinerary timeline: the trip day by day, and every way of changing it by hand. */

import { Redo2, Undo2, WandSparkles } from 'lucide-react';
import {
  Fragment,
  createElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { toastWithUndo } from '../../components/trip/undo.ts';
import {
  Button,
  Callout,
  cn,
  EmptyState,
  ExternalLink,
  IconButton,
  toast,
  useHotkeys,
  useReducedMotion,
} from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { whyLeftFree } from '../../lib/trip/leftFree.ts';
import { syncLegs, useLegSyncStore } from '../../lib/trip/legSync.ts';
import { acceptProposalWithSignals } from '../../lib/trip/signals.ts';
import { destinationNow } from '../../lib/trip/selectors.ts';
import { revisionOf } from '../../lib/trip/undo.ts';
import { useProposals, useTrip, useTripHistory, useTripMeta, useTripsStore } from '../../lib/stores/trips.ts';
import { useDistanceUnits, useUiStore } from '../../lib/stores/ui.ts';
import { useTripWorkspace } from '../../app/trip/workspaceContext.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { createActions } from './actions.ts';
import { DaySection } from './components/DaySection.tsx';
import { DayStrip } from './components/DayStrip.tsx';
import { Panels } from './components/Panels.tsx';
import { preloadDialogs } from './components/dialogChunks.ts';
import { ProposalBar } from './components/ProposalBar.tsx';
import { TimelineProvider } from './components/TimelineProvider.tsx';
import { TripNotices } from './components/TripNotices.tsx';
import { WishlistTray } from './components/WishlistTray.tsx';
import type { EditField, Panel, TimelineEnv } from './context.ts';
import type { DragKit } from './dnd/kit.ts';
import { pendingKit, staticKit } from './dnd/static.tsx';
import { useDragLayer } from './dnd/useDragLayer.ts';
import { describeTarget, locate, type DragSource, type DropTarget } from './model/drag.ts';
import { legsSignature } from './model/lookups.ts';
import { previewedDays, previewMarks } from './model/preview.ts';
import { relativeTime } from './model/relativeTime.ts';
import { savedIdeas } from './model/wishlist.ts';

export interface ItineraryWorkspaceProps {
  tripId: string;
  readOnly?: boolean;
}

export function ItineraryWorkspace({ tripId, readOnly = false }: ItineraryWorkspaceProps) {
  const trip = useTrip(tripId);
  if (!trip) return null;
  // Keyed, so that nothing half-done (a preview, a dialog) carries over to another trip.
  return <Plan key={tripId} tripId={tripId} trip={trip} readOnly={readOnly} />;
}

const tripNow = (tripId: string, fallback: Itinerary): Itinerary =>
  useTripsStore.getState().trips[tripId] ?? fallback;

/** Brings the top of the timeline into view when the traveler has scrolled past it. */
function rewind(element: HTMLElement | null) {
  if (!element) return;
  let scroller = element.parentElement;
  while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) {
    scroller = scroller.parentElement;
  }
  const top = element.getBoundingClientRect().top;
  const limit = scroller ? scroller.getBoundingClientRect().top : 0;
  if (top < limit) element.scrollIntoView({ block: 'start' });
}

/** A plan made in the demo holds invented places. Inside the demo its badge says so already. */
function DemoPlanNotice({ trip }: { trip: Itinerary }) {
  const { status, mode } = useCapabilities();
  if (trip.generatedBy?.mode !== 'mock' || status !== 'ready' || mode === 'demo') return null;
  return (
    <Callout tone="warning" title="Made with demo data">
      The places, hours and travel times in this plan are made up. Plan the trip again for real ones.
    </Callout>
  );
}

/** The days and their headers show the forecast, so whoever it came from is credited under them. */
function WeatherCredit({ trip }: { trip: Itinerary }) {
  const credits = useCapabilities().attributions.filter((line) => /weather/i.test(line));
  const located = trip.center ?? trip.days.some((day) => day.activities.some((a) => a.coordinates));
  if (credits.length === 0 || trip.days.length === 0 || !located) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {credits.map((line, index) => (
        <Fragment key={line}>
          {index > 0 ? ' · ' : ''}
          {line.includes('Open-Meteo') ? (
            <ExternalLink href="https://open-meteo.com/" showHost={false} plain className="text-inherit">
              {line}
            </ExternalLink>
          ) : (
            line
          )}
        </Fragment>
      ))}
    </p>
  );
}

function Plan({ tripId, trip, readOnly }: { tripId: string; trip: Itinerary; readOnly: boolean }) {
  const ephemeral = useTripMeta(tripId)?.ephemeral === true;
  const history = useTripHistory(tripId);
  const workspace = useTripWorkspace();
  const units = useDistanceUnits();
  const reducedMotion = useReducedMotion();
  const selectedDay = useUiStore((s) => s.selectedDayNumber);
  const selectedId = useUiStore((s) => s.selectedActivityId);
  const travel = useLegSyncStore((s) => s.byTrip[tripId]);
  const proposals = useProposals(tripId);

  const [announcement, setAnnouncement] = useState('');
  const [focusRequest, setFocusRequest] = useState<{ keys: string[] } | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [editing, setEditing] = useState<{ activityId: string; field: EditField } | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef(workspace);

  // A stop that is gone takes its open form or dialog with it, so that undoing does not bring it back.
  if (editing && !locate(trip, editing.activityId)) setEditing(null);
  if (panel && 'activityId' in panel && !locate(trip, panel.activityId)) setPanel(null);

  const pending = useMemo(() => proposals.filter((p) => p.status === 'pending'), [proposals]);
  const previewed = readOnly ? undefined : pending.find((p) => p.id === previewId);
  const preview = useMemo(() => {
    if (!previewed) return null;
    const result = useTripsStore.getState().previewProposal(tripId, previewed.id);
    if (!result) return null;
    const { itinerary, errors, diff } = result;
    return {
      itinerary: { ...itinerary, days: previewedDays(trip, itinerary) },
      errors,
      id: previewed.id,
      marks: previewMarks(trip, itinerary, diff),
    };
  }, [tripId, previewed, trip]);

  const shown = preview?.itinerary ?? trip;
  const canEdit = !readOnly && !ephemeral;
  const dragLayer = useDragLayer(canEdit);
  const editable = canEdit && !preview;

  const announce = useCallback((message: string) => {
    // The same sentence twice is still two announcements.
    setAnnouncement((previous) => (previous === message ? `${message}\u00a0` : message));
  }, []);
  const focus = useCallback((keys: string[]) => setFocusRequest({ keys }), []);
  const actions = useMemo(() => createActions(tripId, { focus, announce }), [tripId, focus, announce]);

  // Editing moves or removes what had focus: put it back on the closest thing left.
  useLayoutEffect(() => {
    if (!focusRequest) return;
    const candidates = [...(root.current?.querySelectorAll<HTMLElement>('[data-focus]') ?? [])];
    for (const key of focusRequest.keys) {
      const element = candidates.find((c) => c.dataset.focus === key && !c.matches(':disabled'));
      if (element) {
        element.focus();
        return;
      }
    }
  }, [focusRequest]);

  useLayoutEffect(() => {
    workspaceRef.current = workspace;
  }, [workspace]);

  // A stop picked on the map (or in a panel) scrolls into view in the list.
  useLayoutEffect(() => {
    if (!selectedId) return;
    const stop = [...(root.current?.querySelectorAll<HTMLElement>('[data-stop]') ?? [])].find(
      (c) => c.dataset.stop === selectedId,
    );
    stop?.scrollIntoView({ block: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth' });
  }, [selectedId, reducedMotion]);

  // Soon after opening, while there is surely still a connection.
  useEffect(() => {
    if (!canEdit) return;
    const timer = setTimeout(preloadDialogs, 1500);
    return () => clearTimeout(timer);
  }, [canEdit]);

  // Travel times arrive in the background: say so, without moving anything or taking focus.
  useEffect(() => {
    const signature = () => {
      const current = useTripsStore.getState().trips[tripId];
      return current ? legsSignature(current) : '';
    };
    let heard = signature();
    return useLegSyncStore.subscribe((state, previous) => {
      const at = state.byTrip[tripId]?.syncedAt;
      if (!at || at === previous.byTrip[tripId]?.syncedAt) return;
      const next = signature();
      if (next === heard) return;
      heard = next;
      announce('Travel times updated.');
    });
  }, [tripId, announce]);

  useHotkeys(
    {
      'mod+z': () => actions.history('undo'),
      'mod+shift+z': () => actions.history('redo'),
      'mod+y': () => actions.history('redo'),
    },
    { enabled: editable },
  );

  const edit = useCallback((activityId: string, field: EditField) => setEditing({ activityId, field }), []);
  const closeEdit = useCallback(
    (activityId: string) => {
      setEditing((current) => (current?.activityId === activityId ? null : current));
      focus([`edit:${activityId}`, `title:${activityId}`]);
    },
    [focus],
  );
  const showOnMap = useCallback((activityId: string) => {
    useUiStore.getState().focusOnMap(activityId);
    workspaceRef.current?.showMap();
  }, []);
  // Stable, so that an edit to one stop does not re-render every other one.
  const getTrip = useCallback(() => useTripsStore.getState().trips[tripId]!, [tripId]);

  const env = (kit: DragKit): TimelineEnv => ({
    tripId,
    editable,
    units,
    actions,
    kit,
    getTrip,
    open: setPanel,
    edit,
    closeEdit,
    showOnMap,
  });

  const timeline = (kit: DragKit) => (
    <TimelineProvider env={env(preview || !canEdit ? staticKit : kit)}>{body}</TimelineProvider>
  );

  const shownDay = shown.days.some((d) => d.dayNumber === selectedDay) ? selectedDay : null;
  const days = shownDay === null ? shown.days : shown.days.filter((d) => d.dayNumber === shownDay);
  const now = destinationNow(shown);
  const checked = relativeTime(trip.verifiedAt);
  const stopCount = shown.days.reduce((sum, d) => sum + d.activities.length, 0);
  // On a desktop or tablet workspace the trip header already has undo and redo.
  const ownHistory = canEdit && (workspace === null || workspace.mode === 'phone');

  const selectDay = (dayNumber: number | null) => {
    useUiStore.getState().selectDay(dayNumber);
    rewind(root.current);
  };
  const apply = (proposalId: string) => {
    const before = revisionOf(tripId);
    const result = acceptProposalWithSignals(tripId, proposalId);
    setPreviewId(null);
    if (!result?.applied) {
      toast.error(result?.errors[0]?.message ?? 'The suggestion could not be applied.');
      return;
    }
    const missed = result.errors.length;
    const description =
      missed > 0 ? `${missed} ${missed === 1 ? 'change' : 'changes'} could not be made.` : undefined;
    // An Undo here would take back whatever the traveler did before.
    if (revisionOf(tripId) === before) toast.info('Your plan already has this change', { description });
    else toastWithUndo(tripId, 'Applied the suggestion', { description });
    focus(shown.days.map((d) => `day:${d.dayNumber}`));
  };
  const dismiss = (proposalId: string) => {
    useTripsStore.getState().rejectProposal(tripId, proposalId);
    setPreviewId(null);
    announce('Suggestion dismissed.');
    focus(shown.days.map((d) => `day:${d.dayNumber}`));
  };

  const body = (
    <div ref={root} className={cn('flex min-w-0 flex-col', workspace ? '' : 'scroll-mt-(--header-height)')}>
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>

      {shown.days.length > 1 || ownHistory ? (
        <div
          className={cn(
            // pinned only where it leaves room to read: not on a phone held sideways, nor with large text
            '[@media(min-height:30rem)]:sticky z-(--z-raised) flex items-stretch border-b border-border bg-background',
            workspace ? 'top-0' : 'top-(--header-height)',
          )}
        >
          <div className="min-w-0 flex-1">
            {shown.days.length > 1 ? (
              <DayStrip days={shown.days} selected={shownDay} onSelect={selectDay} today={now.date} />
            ) : null}
          </div>
          {ownHistory ? (
            <div
              className={cn(
                'flex shrink-0 items-center justify-center gap-1 px-1',
                shown.days.length > 1 ? 'flex-col border-l border-border' : 'py-1',
              )}
            >
              <IconButton
                label="Undo"
                size="sm"
                disabled={!history.canUndo || !editable}
                aria-describedby="itinerary-last-change"
                onClick={() => actions.history('undo')}
              >
                <Undo2 aria-hidden="true" />
              </IconButton>
              <IconButton
                label="Redo"
                size="sm"
                disabled={!history.canRedo || !editable}
                onClick={() => actions.history('redo')}
              >
                <Redo2 aria-hidden="true" />
              </IconButton>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className={cn('flex flex-col gap-5 py-3', workspace && 'px-3 pb-8 sm:px-4')}>
        {editable && shown.days.length > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p
              id="itinerary-last-change"
              className="min-w-0 flex-1 truncate text-caption text-muted-foreground"
            >
              {history.undoLabel
                ? `Last change: ${history.undoLabel}`
                : `${shown.days.length} ${shown.days.length === 1 ? 'day' : 'days'}, ${stopCount} ${stopCount === 1 ? 'stop' : 'stops'}`}
            </p>
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<WandSparkles aria-hidden="true" />}
              onClick={() => setPanel({ kind: 'refine' })}
            >
              Re-plan trip
            </Button>
          </div>
        ) : null}

        {canEdit ? (
          <ProposalBar
            pending={pending}
            preview={
              preview ? { id: preview.id, errors: preview.errors, days: preview.marks.changedDays } : null
            }
            shownDay={shownDay}
            onPreview={(id) => {
              setEditing(null);
              setPreviewId(id);
            }}
            onShowDay={selectDay}
            onApply={apply}
            onDismiss={dismiss}
          />
        ) : null}

        <DemoPlanNotice trip={shown} />

        <TripNotices tripId={tripId} />

        {travel?.status === 'error' && canEdit ? (
          <Callout
            tone="warning"
            title="Travel times could not be updated"
            action={
              <Button size="sm" variant="outline" onClick={() => void syncLegs(tripId)}>
                Try again
              </Button>
            }
          >
            The plan is saved. Some travel times may be missing or out of date.
          </Callout>
        ) : null}

        {canEdit ? <WishlistTray trip={shown} /> : null}

        {shown.days.length === 0 ? (
          <EmptyState
            title="No days in this trip yet"
            description={editable ? 'Ask Cicerone to plan them.' : 'There is nothing to show.'}
            action={
              editable ? (
                <Button onClick={() => setPanel({ kind: 'refine' })}>Plan the days</Button>
              ) : undefined
            }
          />
        ) : null}

        {days.map((day) => {
          const here = editing && day.activities.some((a) => a.id === editing.activityId) ? editing : null;
          return (
            <DaySection
              key={day.dayNumber}
              day={day}
              currency={shown.currency}
              city={day.city ?? shown.destination}
              over={day.date < now.date}
              leftFree={day.activities.length === 0 ? whyLeftFree(shown, day, now) : null}
              checked={checked}
              editingId={here?.activityId ?? null}
              editingField={here?.field ?? null}
              travelPending={travel?.status === 'syncing'}
              preview={preview?.marks ?? null}
            />
          );
        })}

        {travel?.attribution ? (
          <p className="text-xs text-muted-foreground">Travel times: {travel.attribution}</p>
        ) : null}
        <WeatherCredit trip={shown} />
      </div>

      {editable && panel ? (
        <Panels
          tripId={tripId}
          trip={trip}
          panel={panel}
          actions={actions}
          announce={announce}
          focus={focus}
          onClose={() => setPanel(null)}
        />
      ) : null}
    </div>
  );

  if (!canEdit) return timeline(staticKit);
  // The plan shows at once, and takes input as soon as it can also be dragged.
  if (!dragLayer) {
    return (
      <div inert aria-busy="true">
        {timeline(pendingKit)}
      </div>
    );
  }

  // createElement, since the component is fetched rather than declared here
  return createElement(dragLayer, {
    titleOf: (source) => titleOf(tripNow(tripId, trip), source),
    describeTarget: (source, target) => describe(tripNow(tripId, trip), source, target),
    onDrop: (source, target) => actions.drop(source, target),
    onSettled: (source) => {
      if (source.kind !== 'stop') return;
      // Moved to a day that is not on screen, the stop is gone: stay on the day shown.
      const days = shown.days.map((d) => `day:${d.dayNumber}`);
      focus([`handle:${source.activityId}`, `title:${source.activityId}`, ...days]);
    },
    children: timeline,
  });
}

function titleOf(trip: Itinerary, source: DragSource): string {
  if (source.kind === 'stop') return locate(trip, source.activityId)?.activity.title ?? 'stop';
  return savedIdeas(trip.wishlist).find((i) => i.key === source.key)?.name ?? 'saved place';
}

function describe(trip: Itinerary, source: DragSource, target: DropTarget): string {
  return describeTarget(trip, target, source.kind === 'stop' ? source.activityId : undefined);
}
