/** When the stop is planned and what that means for it. All of it is the trip's own data. */

import { TriangleAlert } from 'lucide-react';
import type { Ref } from 'react';
import { Badge, cn } from '../../components/ui/index.ts';
import type { ActivityCheckDetails } from '../../lib/trip/hydrate.ts';
import type { Stop } from '../../lib/trip/selectors.ts';
import { MINUTES_PER_DAY, formatDate } from '../../../shared/engine/time.ts';
import { formatDuration } from '../../../shared/format.ts';
import type { OpeningHours } from '../../../shared/schemas.ts';
import { clockTime, visitStatus } from './visitStatus.ts';

export function PlanContext({
  stop,
  startMin,
  hours,
  check,
  ref,
}: {
  stop: Stop;
  /** Where the stop sits on its day's timeline; past 24:00 for a night out. */
  startMin: number | null;
  hours: OpeningHours | undefined;
  check: ActivityCheckDetails | undefined;
  ref?: Ref<HTMLElement>;
}) {
  const { activity, date, dayNumber } = stop;
  const end = startMin === null ? null : clockTime(startMin + activity.durationMinutes);
  const status = visitStatus(hours, date, startMin, activity.durationMinutes, check);

  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-label="In your plan"
      className="flex flex-col gap-1.5 rounded-xl bg-muted p-3.5"
    >
      <p className="text-caption font-semibold text-muted-foreground">In your plan · Day {dayNumber}</p>
      <p className="text-base font-semibold">
        {formatDate(date)},{' '}
        <span className="tabular">
          {activity.time}
          {end ? `–${end}` : ''}
        </span>
        {startMin !== null && startMin >= MINUTES_PER_DAY ? ' (after midnight)' : ''}
        <span className="font-normal text-muted-foreground">
          {' '}
          · {formatDuration(activity.durationMinutes)}
        </span>
      </p>
      {status ? (
        <p>
          <Badge tone={status.tone}>{status.text}</Badge>
        </p>
      ) : null}
      {!hours && check?.hoursForDay ? <p className="text-caption">{check.hoursForDay}</p> : null}
      {activity.description ? <p>{activity.description}</p> : null}
      {activity.userNotes ? (
        <p className="whitespace-pre-line">
          <span className="font-semibold">Your note: </span>
          {activity.userNotes}
        </p>
      ) : null}
      {activity.warnings?.length ? (
        <ul aria-label="Warnings" className="flex flex-col gap-1">
          {activity.warnings.map((warning, index) => (
            <li key={`${warning.code}:${index}`} className="flex items-start gap-1.5 text-caption">
              <TriangleAlert
                aria-hidden="true"
                className={cn(
                  'mt-0.5 size-3.5 shrink-0',
                  warning.severity === 'error' ? 'text-danger' : 'text-warning',
                )}
              />
              {warning.message}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
