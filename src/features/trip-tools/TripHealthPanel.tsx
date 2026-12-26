/**
 * The trust centre: what is wrong with the plan and how to fix it, what has been verified and
 * when, and which checks ran.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { editWithUndo } from '../../components/trip/undo.ts';
import { Collapsible, EmptyState } from '../../components/ui/index.ts';
import { useTripWorkspace } from '../../app/trip/workspaceContext.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useMoment } from '../../lib/hooks/useMoment.ts';
import { useNow } from '../../lib/hooks/useNow.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTrip, useTripMeta, useTripWarnings } from '../../lib/stores/trips.ts';
import { useDistanceUnits, useUiStore } from '../../lib/stores/ui.ts';
import { useHydrationStore } from '../../lib/trip/hydrate.ts';
import { fixesFor, type Fix, type FixContext } from '../../lib/trip/fixes.ts';
import { effectivePreferences } from '../../lib/trip/itinerary.ts';
import { countLabel } from '../../lib/trip/labels.ts';
import { allStops, placesOf, type Stop } from '../../lib/trip/selectors.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { AlternativesDialog } from './AlternativesDialog.tsx';
import { RefineDialog } from './RefineDialog.tsx';
import { Cautions } from './health/Cautions.tsx';
import { ChecksList } from './health/ChecksList.tsx';
import { useRecheckStore } from './health/checked.ts';
import { Findings, type FindingActions } from './health/Findings.tsx';
import { HealthSummary } from './health/HealthSummary.tsx';
import {
  checksOf,
  findingsOf,
  groupByDay,
  hoursState,
  needsAttention,
  travelState,
  verdictOf,
  type Item,
} from './health/report.ts';
import { useCachedHolidays, useHoursOfStopsToMove } from './health/useContextData.ts';
import { roughDays } from './weather/conditions.ts';
import { Verification } from './health/Verification.tsx';
import { focusIsLost } from './shared/focus.ts';
import { useTripWeather } from './weather/useTripWeather.ts';

type Opened =
  | { kind: 'alternatives'; activityId: string; hint: string | undefined }
  | { kind: 'replan'; dayNumber: number | undefined; instruction: string };

export function TripHealthPanel({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  return trip ? <Health tripId={tripId} trip={trip} /> : null;
}

function Health({ tripId, trip }: { tripId: string; trip: Itinerary }) {
  const readOnly = useTripMeta(tripId)?.ephemeral === true;
  const warnings = useTripWarnings(tripId);
  const profile = useProfileStore((s) => s.profile.preferences);
  const hydration = useHydrationStore((s) => s.byTrip[tripId]);
  const result = useRecheckStore((s) => s.byTrip[tripId]);
  const weather = useTripWeather(tripId);
  const holidays = useCachedHolidays(trip);
  const hours = useHoursOfStopsToMove(trip, warnings);
  const units = useDistanceUnits();
  const workspace = useTripWorkspace();
  const { status, canPlan } = useCapabilities();
  const now = useNow(60_000);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [notesOpen, setNotesOpen] = useState<boolean | null>(null);
  const summary = useRef<HTMLElement>(null);
  // A fix or a swap takes its own button with it; the keyboard is then put on the new verdict.
  const [acted, setActed] = useState(0);
  useEffect(() => {
    if (acted && focusIsLost()) summary.current?.focus();
  }, [acted]);

  // While the configuration is loading nothing is known to be missing.
  const suggest = canPlan || status === 'loading';
  const preferences = useMemo(() => effectivePreferences(trip, profile), [trip, profile]);
  const items = useMemo(() => findingsOf(trip, warnings), [trip, warnings]);
  const moment = useMoment(trip);
  const fixes = useMemo(() => {
    const found = new Map<string, Fix[]>();
    if (readOnly) return found;
    const context: FixContext = { trip, preferences, hours, canPlan: suggest, moment };
    for (const { key, warning, stop } of items) {
      found.set(key, fixesFor({ warning, ...(stop ? { activityId: stop.activity.id } : {}) }, context));
    }
    return found;
  }, [items, trip, preferences, hours, suggest, moment, readOnly]);

  const stops = allStops(trip);
  if (stops.length === 0) {
    return (
      <div className="p-4">
        <EmptyState
          compact
          headingLevel={3}
          title="Nothing to check yet"
          description="Add a stop to your plan and it is checked here."
        />
      </div>
    );
  }

  const places = placesOf(trip);
  const rough = roughDays(trip, weather.days).filter(({ day }) => day.date >= moment.date);
  const kinds = { forecast: 0, climate: 0, observed: 0 };
  for (const day of weather.days.values()) kinds[day.kind] += 1;
  const checks = checksOf({
    trip,
    items,
    preferences,
    places,
    hours: hoursState(trip, hydration, now.getTime()),
    travel: travelState(trip),
    weather: { days: weather.days.size, kinds, concerns: rough.length },
    holidays: holidays?.length,
  });
  const verdict = verdictOf(items, checks, places.sample);
  const attention = items.filter(needsAttention);
  const notes = items.filter((item) => !needsAttention(item));

  const show = (stop: Stop) => {
    const ui = useUiStore.getState();
    // A list filtered to another day would not contain the stop.
    if (ui.selectedDayNumber !== null && ui.selectedDayNumber !== stop.dayNumber) {
      ui.selectDay(stop.dayNumber);
    }
    useUiStore.getState().focusOnMap(stop.activity.id);
    if (workspace?.mode === 'phone') workspace.showPlan();
    else if (workspace?.mode === 'tablet') workspace.closePanel();
  };

  const apply = (fix: Fix, item: Item) => {
    switch (fix.kind) {
      case 'apply':
        editWithUndo(tripId, fix.ops, {
          label: fix.label,
          title: fix.label,
          description: fix.alsoMoves.length ? `Also moved ${fix.alsoMoves.join(', ')}.` : undefined,
          taste: false,
        });
        setActed((n) => n + 1);
        return;
      case 'alternatives':
        setOpened({ kind: 'alternatives', activityId: fix.activityId, hint: fix.hint });
        return;
      case 'replan':
        setOpened({ kind: 'replan', dayNumber: fix.dayNumber, instruction: fix.instruction });
        return;
      case 'details':
        useUiStore
          .getState()
          .openDetails({ activityId: fix.activityId, name: item.stop?.activity.title ?? '' });
        return;
      case 'budget':
        workspace?.openPanel('budget');
    }
  };

  const actions: FindingActions = {
    fixesFor: (item) =>
      (fixes.get(item.key) ?? []).filter((fix) => fix.kind !== 'budget' || workspace !== null),
    apply,
    show,
  };

  const openBrief = workspace ? () => workspace.openPanel('brief') : undefined;
  const closeOpened = (open: boolean) => {
    if (open) return;
    setOpened(null);
    setActed((n) => n + 1);
  };

  return (
    <div className="flex flex-col gap-6 p-4 text-sm">
      <HealthSummary ref={summary} score={warnings.score} verdict={verdict} />

      {attention.length ? (
        <section aria-labelledby={`${tripId}-attention`} className="flex flex-col gap-3">
          <h3 id={`${tripId}-attention`} className="text-subheading">
            To fix and check
          </h3>
          <Findings groups={groupByDay(trip, attention)} actions={actions} />
        </section>
      ) : null}

      <Verification
        tripId={tripId}
        readOnly={readOnly}
        places={places}
        lines={checks}
        hydration={hydration}
        result={result}
        checkedAt={hydration?.checkedAt ?? trip.verifiedAt}
        now={now}
      />

      <Cautions
        days={rough}
        holidays={holidays ?? []}
        attributions={weather.attributions}
        units={units}
        canAsk={suggest && !readOnly}
      />

      {notes.length ? (
        <Collapsible
          headingLevel={3}
          title={<span className="text-subheading">{countLabel(notes.length, 'note')}</span>}
          open={notesOpen ?? attention.length === 0}
          onOpenChange={setNotesOpen}
        >
          <Findings groups={groupByDay(trip, notes)} actions={actions} />
        </Collapsible>
      ) : null}

      <Collapsible
        headingLevel={3}
        title={<span className="text-subheading">What was checked</span>}
        defaultOpen={attention.length === 0}
      >
        <ChecksList lines={checks} onOpenBrief={openBrief} />
      </Collapsible>

      {opened?.kind === 'alternatives' ? (
        <AlternativesDialog
          tripId={tripId}
          activityId={opened.activityId}
          initialHint={opened.hint}
          open
          onOpenChange={closeOpened}
        />
      ) : null}
      {opened?.kind === 'replan' ? (
        <RefineDialog
          tripId={tripId}
          dayNumber={opened.dayNumber}
          initialInstruction={opened.instruction}
          open
          onOpenChange={closeOpened}
        />
      ) : null}
    </div>
  );
}
