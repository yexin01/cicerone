import { WandSparkles } from 'lucide-react';
import { Fragment, memo, type ReactNode } from 'react';
import { Button } from '../../../components/ui/index.ts';
import { useCapabilities } from '../../../lib/config.ts';
import { getSelectedOption } from '../../../../shared/engine/transport.ts';
import type { Activity, DayPlan } from '../../../../shared/schemas.ts';
import { useTimeline, type EditField } from '../context.ts';
import { daySpans } from '../model/clock.ts';
import type { PreviewMarks } from '../model/preview.ts';
import { DayHeader } from './DayHeader.tsx';
import { StopCard } from './StopCard.tsx';
import { AddHere, TravelLeg } from './TravelLeg.tsx';

export interface DaySectionProps {
  day: DayPlan;
  currency: string;
  /** Where the day is, for map and booking links. */
  city: string;
  /** The day is in the past, seen from the destination. */
  over: boolean;
  /** Why an empty day is not there to be planned, if so. */
  leftFree: string | null;
  checked: string | null;
  /** The stop of this day being edited, if any. */
  editingId: string | null;
  editingField: EditField | null;
  travelPending: boolean;
  preview: PreviewMarks | null;
}

/** Gaps of half an hour or more are worth pointing out. */
const FREE_MINUTES = 30;

export const DaySection = memo(function DaySection({
  day,
  currency,
  city,
  over,
  leftFree,
  checked,
  editingId,
  editingField,
  travelPending,
  preview,
}: DaySectionProps) {
  const { tripId, editable, kit } = useTimeline();
  const n = day.dayNumber;
  const headingId = `day-${tripId}-${n}`;
  const spans = daySpans(day.activities);
  const ghosts = preview?.ghosts[n] ?? [];
  const empty = day.activities.length === 0 && ghosts.length === 0;

  const freeAfter = (i: number): number | null => {
    const from = spans[i];
    const to = spans[i + 1];
    if (!from || !to) return null;
    const travel = getSelectedOption(day.activities[i]?.leg)?.durationMinutes ?? 0;
    const free = Math.floor(to.start - from.end - travel);
    return free >= FREE_MINUTES ? free : null;
  };

  const ghostItems = (after: string | null): ReactNode =>
    ghosts
      .filter((g) => g.after === after)
      .map((g) => (
        <li key={`ghost-${g.activity.id}`} aria-label={`Removed: ${g.activity.title}`} className="pb-3">
          <GhostStop activity={g.activity} day={day} currency={currency} />
        </li>
      ));

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2" data-day={n}>
      <DayHeader day={day} currency={currency} headingId={headingId} over={over} />
      {empty ? (
        <kit.Slot dayNumber={n} index={0}>
          <EmptyDay dayNumber={n} leftFree={leftFree} />
        </kit.Slot>
      ) : (
        <ol aria-label={`Day ${n} stops`} className="flex flex-col">
          {ghostItems(null)}
          {day.activities.map((activity, i) => {
            const next = day.activities[i + 1];
            return (
              <Fragment key={activity.id}>
                <StopItem activityId={activity.id}>
                  {i === 0 ? <kit.Slot dayNumber={n} index={0} className="h-3" /> : null}
                  <StopCard
                    activity={activity}
                    day={day}
                    index={i}
                    currency={currency}
                    checked={checked}
                    editing={editingId === activity.id ? editingField : null}
                    marks={preview?.marks[activity.id]}
                    over={over}
                  />
                  <kit.Slot dayNumber={n} index={i + 1}>
                    {next ? (
                      <TravelLeg
                        from={activity}
                        to={next}
                        city={city}
                        currency={currency}
                        pending={travelPending}
                        free={freeAfter(i)}
                        changes={editable}
                        dayNumber={n}
                      />
                    ) : (
                      <div className="h-3" />
                    )}
                  </kit.Slot>
                </StopItem>
                {ghostItems(activity.id)}
              </Fragment>
            );
          })}
        </ol>
      )}
      {editable ? <AddHere dayNumber={n} /> : null}
    </section>
  );
});

function EmptyDay({ dayNumber, leftFree }: { dayNumber: number; leftFree: string | null }) {
  const { editable, open } = useTimeline();
  const { canPlan } = useCapabilities();
  const inviting = editable && leftFree === null;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-border-strong p-4">
      <p className="min-w-48 flex-1 text-sm text-muted-foreground">
        {leftFree ?? 'Nothing planned yet.'}
        {!inviting
          ? ''
          : canPlan
            ? ' Add a stop, drag one here, or let Cicerone plan the day.'
            : ' Add a stop or drag one here.'}
      </p>
      {inviting && canPlan ? (
        <Button
          leadingIcon={<WandSparkles aria-hidden="true" />}
          data-focus={`plan:${dayNumber}`}
          onClick={() => open({ kind: 'refine', dayNumber })}
        >
          Plan day {dayNumber}
        </Button>
      ) : null}
    </div>
  );
}

function StopItem({ activityId, children }: { activityId: string; children: ReactNode }) {
  return (
    <li data-stop={activityId} aria-labelledby={`stop-${activityId}-title`} className="scroll-mt-40">
      {children}
    </li>
  );
}

function GhostStop({ activity, day, currency }: { activity: Activity; day: DayPlan; currency: string }) {
  return (
    <StopCard
      activity={activity}
      day={{ ...day, activities: [activity] }}
      index={0}
      currency={currency}
      checked={null}
      editing={null}
      ghost
    />
  );
}
