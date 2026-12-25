// Walking-skeleton version: the trip-tools workstream (U1b) replaces this file and keeps the props.
import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react';
import { Button, Callout, EmptyState } from '../../components/ui/index.ts';
import { useTrip, useTripMeta, useTripWarnings } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { hydrateTrip, useHydrationStore } from '../../lib/trip/hydrate.ts';
import { countLabel, warningCounts } from '../../lib/trip/labels.ts';
import { allStops } from '../../lib/trip/selectors.ts';
import { useTripWorkspace } from '../../app/trip/workspaceContext.ts';
import { formatDate, todayInTimeZone } from '../../../shared/engine/time.ts';
import type { ActivityWarning } from '../../../shared/schemas.ts';

const ICONS = { error: CircleAlert, warn: TriangleAlert, info: Info } as const;
const TONES = { error: 'text-danger', warn: 'text-warning', info: 'text-info' } as const;
const SEVERITY = { error: 'Problem', warn: 'Warning', info: 'Note' } as const;

function Warning({ warning }: { warning: ActivityWarning }) {
  const Icon = ICONS[warning.severity];
  return (
    <span className="flex items-start gap-2">
      <Icon aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${TONES[warning.severity]}`} />
      <span>
        <span className="sr-only">{SEVERITY[warning.severity]}: </span>
        {warning.message}
      </span>
    </span>
  );
}

export function TripHealthPanel({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  const readOnly = useTripMeta(tripId)?.ephemeral === true;
  const warnings = useTripWarnings(tripId);
  const hydration = useHydrationStore((s) => s.byTrip[tripId]);
  const workspace = useTripWorkspace();
  if (!trip) return null;
  const { attention, notes } = warningCounts(warnings);

  const stops = allStops(trip).filter((s) => !['logistics', 'blocked'].includes(s.activity.type));
  const verified = stops.filter((s) => s.activity.verification === 'verified').length;
  const flagged = allStops(trip).filter((s) => warnings.byActivity[s.activity.id]?.length);
  const checkedAt = hydration?.checkedAt ?? trip.verifiedAt;
  const checking = hydration?.status === 'checking';

  const show = (activityId: string) => {
    useUiStore.getState().focusOnMap(activityId);
    if (workspace?.mode === 'phone') workspace.showPlan();
  };

  return (
    <div className="flex flex-col gap-5 p-4 text-sm">
      <section aria-label="Summary" className="flex flex-col gap-1">
        <p className="text-title tabular">
          {warnings.score}
          <span className="text-subheading text-muted-foreground"> / 100</span>
        </p>
        <p className="text-muted-foreground">
          {attention === 0
            ? 'No problems found in times, hours or travel.'
            : `${countLabel(attention, 'thing')} to look at.`}
          {notes > 0 ? ` ${countLabel(notes, 'note')} below.` : ''}
        </p>
      </section>

      <section aria-label="Verification" className="flex flex-col gap-2 rounded-lg bg-muted p-3">
        <p className="flex items-center gap-2 font-semibold">
          <CircleCheck aria-hidden="true" className="size-4 text-success" />
          {verified} of {countLabel(stops.length, 'stop')} matched to a real place
        </p>
        <p className="text-caption text-muted-foreground">
          {checkedAt
            ? `Last checked ${formatDate(todayInTimeZone(trip.timeZone, new Date(checkedAt)))}.`
            : 'Not checked yet.'}
        </p>
        {hydration?.status === 'error' ? (
          <Callout tone="warning" live>
            Could not check the places. {hydration.error?.message}
          </Callout>
        ) : null}
        {readOnly ? null : (
          <Button
            size="sm"
            variant="outline"
            className="self-start"
            loading={checking}
            onClick={() => void hydrateTrip(tripId, { force: true })}
          >
            Check again
          </Button>
        )}
      </section>

      {warnings.count === 0 ? (
        <EmptyState
          compact
          headingLevel={3}
          title="Looking good"
          description="Opening hours, travel times, the day window and your budget were checked."
        />
      ) : null}

      {warnings.trip.length > 0 ? (
        <section aria-labelledby={`${tripId}-trip-warnings`} className="flex flex-col gap-2">
          <h3 id={`${tripId}-trip-warnings`} className="text-subheading">
            The whole trip
          </h3>
          <ul className="flex flex-col gap-2">
            {warnings.trip.map((warning) => (
              <li key={`${warning.code}|${warning.message}`}>
                <Warning warning={warning} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {flagged.length > 0 ? (
        <section aria-labelledby={`${tripId}-stop-warnings`} className="flex flex-col gap-2">
          <h3 id={`${tripId}-stop-warnings`} className="text-subheading">
            Stops
          </h3>
          <ul className="flex flex-col gap-3">
            {flagged.map(({ activity, dayNumber }) => (
              <li key={activity.id} className="flex flex-col gap-1.5 rounded-lg border border-border p-3">
                <p className="font-semibold">
                  Day {dayNumber}, <span className="tabular">{activity.time}</span>: {activity.title}
                </p>
                {warnings.byActivity[activity.id]?.map((warning) => (
                  <Warning key={`${warning.code}|${warning.message}`} warning={warning} />
                ))}
                <Button
                  size="sm"
                  variant="ghost"
                  className="self-start"
                  aria-label={`Show in plan: ${activity.title}`}
                  onClick={() => show(activity.id)}
                >
                  Show in plan
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
