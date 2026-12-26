/** Before and after of a better order for one day, measured before it is claimed. */

import { useQuery } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { useMemo, useState } from 'react';
import { editWithUndo } from '../../../components/trip/undo.ts';
import { Button, Callout, Dialog, LoadingBlock, cn } from '../../../components/ui/index.ts';
import { getMatrix } from '../../../lib/api/endpoints.ts';
import { useProfileStore } from '../../../lib/stores/profile.ts';
import { effectivePreferences } from '../../../lib/trip/itinerary.ts';
import { destinationNow } from '../../../lib/trip/selectors.ts';
import { formatDuration } from '../../../../shared/format.ts';
import type { DayPlan, Itinerary, TravelMode } from '../../../../shared/schemas.ts';
import {
  dayMode,
  evaluateOrder,
  holdStarted,
  locatedIndexes,
  matrixForDay,
  type OrderRow,
} from './evaluate.ts';

const MODES: Record<TravelMode, string> = {
  walk: 'walking',
  bicycle: 'cycling',
  transit: 'public transport',
  drive: 'driving',
};

const SOURCES: Record<string, string> = {
  google: 'Travel times from Google.',
  osrm: 'Travel times from OpenStreetMap routing.',
  valhalla: 'Travel times from OpenStreetMap routing.',
  estimate: 'Travel times are estimated from straight-line distances.',
  mock: 'Demo travel times, estimated from straight-line distances.',
};

function Order({ title, rows, compare }: { title: string; rows: OrderRow[]; compare?: OrderRow[] }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <h3 className="text-caption font-semibold text-muted-foreground">{title}</h3>
      <ol aria-label={title} className="flex flex-col gap-1">
        {rows.map((row, i) => {
          const moved = compare !== undefined && compare[i]?.id !== row.id;
          return (
            <li
              key={row.id}
              className={cn(
                'flex items-start gap-2 rounded-md border px-2 py-1.5',
                moved ? 'border-primary bg-primary-subtle' : 'border-border bg-surface',
              )}
            >
              <span className="tabular shrink-0 text-muted-foreground">{row.time}</span>
              <span className="min-w-0 flex-1 break-words">
                {row.title}
                {moved ? <span className="sr-only">, new position</span> : null}
              </span>
              {row.fixed ? (
                <>
                  <Lock aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                  <span className="sr-only">, stays in place</span>
                </>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export default function OptimizeDialog({
  tripId,
  trip,
  day,
  onClose,
}: {
  tripId: string;
  trip: Itinerary;
  day: DayPlan;
  onClose: () => void;
}) {
  const profile = useProfileStore((s) => s.profile.preferences);
  const [now] = useState(() => destinationNow(trip));
  const mode = dayMode(day);
  const indexes = locatedIndexes(day);
  const points = indexes.map((i) => ({ location: day.activities[i]!.coordinates! }));
  const matrix = useQuery({
    queryKey: ['routes', 'matrix', mode, points],
    queryFn: ({ signal }) => getMatrix({ points, mode }, { signal }),
    enabled: points.length >= 2,
    staleTime: 10 * 60_000,
    gcTime: 10 * 60_000,
    retry: false,
  });
  // Offline, the request waits; straight-line figures are still worth showing.
  const measuring = matrix.isPending && matrix.fetchStatus === 'fetching';
  const durations = matrix.data?.durationsMinutes;

  const evaluation = useMemo(
    () =>
      evaluateOrder(
        trip,
        holdStarted(day, now),
        effectivePreferences(trip, profile),
        durations ? matrixForDay(day, locatedIndexes(day), durations) : undefined,
      ),
    [trip, day, now, profile, durations],
  );

  const how = durations ? MODES[mode] : 'walking';
  const source = durations
    ? (SOURCES[matrix.data?.provider ?? ''] ?? 'Travel times from the route provider.')
    : 'Routed travel times are not available right now, so this uses straight-line estimates.';
  const saved = formatDuration(evaluation.savedMinutes);
  const worse = evaluation.problems.length > 0;
  const offered = !measuring && evaluation.kind === 'better';

  const apply = () => {
    const applied = editWithUndo(tripId, [evaluation.op], {
      label: `Optimize day ${day.dayNumber}`,
      title: `Day ${day.dayNumber} reordered`,
      description: `Saves about ${saved} of ${how}.`,
    });
    if (applied) onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Optimize day ${day.dayNumber}`}
      description={
        day.date === now.date
          ? 'What has begun stays where it is, and so do locked stops, meals, bookings, travel and stops you gave a time.'
          : 'Locked stops, meals, bookings, travel and stops you gave a time stay where they are.'
      }
      footer={
        offered ? (
          worse ? (
            <>
              <Button variant="outline" onClick={apply}>
                Apply anyway
              </Button>
              <Button onClick={onClose}>Keep my order</Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={onClose}>
                Keep my order
              </Button>
              <Button data-autofocus="" onClick={apply}>
                Apply new order
              </Button>
            </>
          )
        ) : (
          <Button variant="outline" onClick={onClose}>
            {measuring ? 'Cancel' : 'Close'}
          </Button>
        )
      }
    >
      {measuring ? (
        <LoadingBlock label="Measuring travel times between your stops" />
      ) : (
        <div className="flex flex-col gap-4 text-sm">
          {evaluation.kind === 'same' ? (
            <p role="status">
              This day is already in a good order: no other order of the stops that can move saves enough time
              to be worth it.
            </p>
          ) : (
            <p role="status" className="text-subheading">
              This order saves about {saved} of {how}.
            </p>
          )}
          {evaluation.kind === 'unsafe' ? (
            <Callout tone="warning" title="Not offered">
              It would change the time of a locked stop or of booked travel.
            </Callout>
          ) : null}
          {worse && evaluation.kind === 'better' ? (
            <Callout tone="warning" title="It would also cause problems">
              <ul className="flex list-disc flex-col gap-1 pl-4">
                {evaluation.problems.map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            </Callout>
          ) : null}
          {evaluation.kind === 'same' ? null : (
            <div className="grid gap-4 sm:grid-cols-2">
              <Order title="Now" rows={evaluation.before} />
              <Order title="Suggested" rows={evaluation.after} compare={evaluation.before} />
            </div>
          )}
          <p className="text-caption text-muted-foreground">
            {source}
            {evaluation.kind === 'same'
              ? ''
              : ' Opening hours are not compared here: re-check them in Trip health.'}
          </p>
          {matrix.isError ? (
            <Button size="sm" variant="ghost" className="self-start" onClick={() => void matrix.refetch()}>
              Try routed times again
            </Button>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
