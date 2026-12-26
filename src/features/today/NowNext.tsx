/** The two things that matter on the road: what is happening now, and when to leave for what is next. */

import { Check, Clock } from 'lucide-react';
import { Badge, Button, Card, Progress } from '../../components/ui/index.ts';
import { formatDistance, formatDuration } from '../../../shared/format.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import type { DistanceUnits } from '../../lib/stores/ui.ts';
import { minutesUntil, type TripClock } from './clock.ts';
import type { DayStop } from './dayModel.ts';
import { clockText, MODE_TEXT, relativeText } from './format.ts';
import { leaveMinute, type Travel } from './leave.ts';
import { DetailsButton, DirectionsButton, StopExtras } from './StopExtras.tsx';

interface Shared {
  tripId: string;
  trip: Itinerary;
  city: string;
  date: string;
  clock: TripClock;
  booked: ReadonlySet<string>;
}

const span = (stop: DayStop) => `${clockText(stop.start)}–${clockText(stop.end)}`;

export function NowCard({
  tripId,
  trip,
  city,
  date,
  clock,
  booked,
  current,
  stops,
  next,
  nowMin,
  onDone,
}: Shared & {
  current: DayStop | undefined;
  stops: readonly DayStop[];
  next: DayStop | undefined;
  nowMin: number;
  onDone: (stop: DayStop) => void;
}) {
  let headline = 'Nothing planned today';
  let detail = 'Add something from the places near you, or ask Cicerone.';
  if (!current && stops.length > 0) {
    if (next) {
      const first = stops.every((s) => s.start >= next.start);
      headline = first && nowMin < next.start ? 'Your day has not started yet' : 'Free time';
      detail = `${first ? 'First up' : 'Free until'} ${clockText(next.start)}: ${next.activity.title}.`;
    } else {
      headline = 'That is everything for today';
      detail = stops.some((s) => s.status === 'earlier')
        ? 'Tick off what you did in the plan below, or move what you missed.'
        : 'Enjoy your evening.';
    }
  }

  return (
    <Card as="section" aria-label="Now" className="flex flex-col gap-3 p-4 sm:p-5">
      <p className="eyebrow text-accent">Now</p>
      {current ? (
        <>
          <div className="flex min-w-0 flex-col gap-1">
            <h2 className="text-title break-words">{current.activity.title}</h2>
            <p className="tabular text-muted-foreground">
              {span(current)} ·{' '}
              {formatDuration(Math.max(0, minutesUntil(date, current.end, clock.zone, clock.now)))} left
            </p>
          </div>
          <Progress
            label={`Time at ${current.activity.title}`}
            hideLabel
            value={nowMin - current.start}
            max={current.activity.durationMinutes}
          />
          <div className="flex flex-wrap gap-2">
            <Button leadingIcon={<Check aria-hidden="true" />} onClick={() => onDone(current)}>
              Mark done
              <span className="sr-only">: {current.activity.title}</span>
            </Button>
            <DirectionsButton trip={trip} activity={current.activity} city={city} />
            <DetailsButton activity={current.activity} date={date} />
          </div>
          <StopExtras tripId={tripId} activity={current.activity} booked={booked.has(current.activity.id)} />
        </>
      ) : (
        <div className="flex flex-col gap-1">
          <h2 className="text-title">{headline}</h2>
          <p className="text-muted-foreground">{detail}</p>
        </div>
      )}
    </Card>
  );
}

/** When to set off, said no more precisely than it is known. */
function LeaveBy({
  next,
  travel,
  date,
  clock,
  units,
  onRunningLate,
}: {
  next: DayStop;
  travel: Travel | null;
  date: string;
  clock: TripClock;
  units: DistanceUnits;
  onRunningLate: ((minutes: number) => void) | undefined;
}) {
  const startsIn = minutesUntil(date, next.start, clock.zone, clock.now);
  if (!travel) {
    return (
      <p className="flex items-start gap-2 text-sm text-muted-foreground">
        <Clock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span>How long the journey takes is not known. Check the directions before you set off.</span>
      </p>
    );
  }
  if (travel.minutes === 0) {
    const beside = travel.from === 'stay' ? 'your stay' : travel.fromTitle;
    return (
      <p className="text-subheading">
        {travel.from === 'here' ? 'You are there.' : `No journey: it is right by ${beside}.`}
      </p>
    );
  }

  const leaveAt = leaveMinute(next.start, travel);
  const leaveIn = minutesUntil(date, leaveAt, clock.zone, clock.now);
  const late = travel.minutes - startsIn;
  const origin =
    travel.from === 'here'
      ? 'from where you are'
      : travel.from === 'stay'
        ? 'from your stay'
        : `from ${travel.fromTitle}`;

  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg bg-primary-subtle px-3.5 py-3 break-words">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="tabular text-heading">
          {leaveIn > 0 ? `Leave by ${travel.estimated ? 'about ' : ''}${clockText(leaveAt)}` : 'Leave now'}
        </span>
        {leaveIn > 0 ? <span className="tabular text-muted-foreground">{relativeText(leaveIn)}</span> : null}
        {travel.estimated ? <Badge variant="outline">Estimate</Badge> : null}
      </p>
      <p className="text-sm">
        {travel.estimated ? 'About ' : ''}
        {formatDuration(travel.minutes)} {MODE_TEXT[travel.mode]} {origin}
        {travel.distanceMeters === undefined ? '' : ` (${formatDistance(travel.distanceMeters, units)})`}
        {travel.estimated ? ', worked out from the straight-line distance.' : '.'}
      </p>
      {late > 0 ? (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <p className="text-sm font-semibold text-warning">
            You would arrive {formatDuration(late)} after the {clockText(next.start)} start.
          </p>
          {onRunningLate ? (
            <Button size="sm" variant="outline" onClick={() => onRunningLate(late)}>
              Re-time the day
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function NextCard({
  tripId,
  trip,
  city,
  date,
  clock,
  booked,
  next,
  travel,
  units,
  laterDay,
  onRunningLate,
}: Shared & {
  next: DayStop | undefined;
  travel: Travel | null;
  units: DistanceUnits;
  /** The first stop of the following day, shown once today has nothing more. */
  laterDay: { date: string; title: string; time: string } | undefined;
  onRunningLate: ((minutes: number) => void) | undefined;
}) {
  return (
    <Card as="section" aria-label="Next" className="flex flex-col gap-3 p-4 sm:p-5">
      <p className="eyebrow text-accent">Next</p>
      {next ? (
        <>
          <div className="flex min-w-0 flex-col gap-1">
            <h2 className="text-title break-words">{next.activity.title}</h2>
            <p className="tabular text-muted-foreground">
              {span(next)} · starts {relativeText(minutesUntil(date, next.start, clock.zone, clock.now))}
            </p>
          </div>
          <LeaveBy
            next={next}
            travel={travel}
            date={date}
            clock={clock}
            units={units}
            onRunningLate={onRunningLate}
          />
          <div className="flex flex-wrap gap-2 [&>a]:flex-1">
            <DirectionsButton trip={trip} activity={next.activity} city={city} mode={travel?.mode} primary />
            <DetailsButton activity={next.activity} date={date} size="lg" variant="outline" />
          </div>
          <StopExtras tripId={tripId} activity={next.activity} booked={booked.has(next.activity.id)} />
        </>
      ) : (
        <p className="text-muted-foreground">
          {laterDay
            ? `Nothing more today. ${formatDate(laterDay.date)} starts at ${laterDay.time} with ${laterDay.title}.`
            : 'Nothing more on the plan.'}
        </p>
      )}
    </Card>
  );
}
