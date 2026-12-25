import { Fragment, memo, type ReactNode } from 'react';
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
      <DayHeader day={day} currency={currency} headingId={headingId} />
      {empty ? (
        <kit.Slot dayNumber={n} index={0}>
          <p className="rounded-xl border border-dashed border-border-strong p-4 text-sm text-muted-foreground">
            Nothing planned yet.
            {editable ? ' Add a stop, drag one here, or ask Cicerone.' : ''}
          </p>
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
