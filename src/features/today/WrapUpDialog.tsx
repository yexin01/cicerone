/** "I'm done for today": what is left moves to the next day, in one step that can be taken back. */

import { useMemo, useState } from 'react';
import { Button, Checkbox, Dialog } from '../../components/ui/index.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import type { Itinerary, TravelPreferences } from '../../../shared/schemas.ts';
import { applyChange, type Change } from './actions.ts';
import { followingDay, type DayStop } from './dayModel.ts';
import { clockText, shiftText } from './format.ts';
import { planWrapUp } from './replan.ts';

export function WrapUpDialog({
  tripId,
  trip,
  dayNumber,
  stops,
  done,
  booked,
  preferences,
  onClose,
  onApplied,
}: {
  tripId: string;
  trip: Itinerary;
  dayNumber: number;
  stops: readonly DayStop[];
  done: ReadonlySet<string>;
  booked: ReadonlySet<string>;
  preferences: TravelPreferences;
  onClose: () => void;
  onApplied: (change: Change) => void;
}) {
  const open = stops.filter((s) => s.status !== 'done');
  // What has not started yet is what "the rest" means; anything earlier is for the traveler to add.
  const [chosen, setChosen] = useState<ReadonlySet<string>>(
    () => new Set(open.filter((s) => !s.fixed && s.status !== 'earlier').map((s) => s.activity.id)),
  );
  const next = followingDay(trip, dayNumber);
  const plan = useMemo(
    () =>
      planWrapUp({
        itinerary: trip,
        dayNumber,
        ids: chosen,
        doneIds: done,
        bookedIds: booked,
        preferences,
      }),
    [trip, dayNumber, chosen, done, booked, preferences],
  );

  const count = [...chosen].filter((id) => open.some((s) => s.activity.id === id && !s.fixed)).length;
  const noun = count === 1 ? 'stop' : 'stops';
  const label = next ? `Move ${count} ${noun} to the next day` : `Take ${count} ${noun} off today`;

  const apply = () => {
    if (!plan || plan.blocker) return;
    const change = applyChange(
      tripId,
      plan.ops,
      'Done for today',
      next ? `Moved ${count} ${noun} to ${formatDate(next.date)}.` : `Took ${count} ${noun} off today.`,
    );
    if (change) onApplied(change);
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
      title="Done for today?"
      description={
        next
          ? `Choose what to carry over to ${formatDate(next.date)}. Booked and locked stops stay.`
          : 'This is the last day, so what you choose is taken off the plan. Booked and locked stops stay.'
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={next ? 'primary' : 'danger'}
            onClick={apply}
            aria-disabled={!plan || plan.blocker !== null || undefined}
          >
            {label}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {open.length === 0 ? <p>Everything on today's plan is ticked off. Well done.</p> : null}
        <ul className="flex flex-col gap-1">
          {open.map((stop) => (
            <li key={stop.activity.id}>
              <Checkbox
                label={`${clockText(stop.start)} ${stop.activity.title}`}
                description={
                  stop.fixed
                    ? 'Stays: it is booked or locked.'
                    : next && plan?.arrivals[stop.activity.id]
                      ? `Goes to ${plan.arrivals[stop.activity.id]} on ${formatDate(next.date)}.`
                      : undefined
                }
                disabled={Boolean(stop.fixed)}
                checked={!stop.fixed && chosen.has(stop.activity.id)}
                onCheckedChange={(on) =>
                  setChosen((now) => {
                    const set = new Set(now);
                    if (on) set.add(stop.activity.id);
                    else set.delete(stop.activity.id);
                    return set;
                  })
                }
              />
            </li>
          ))}
        </ul>
        <p aria-live="polite" className="text-sm empty:sr-only">
          {next && plan && plan.nextDayShifts.length > 0 ? shiftText(next.date, plan.nextDayShifts) : null}
        </p>
        <p aria-live="polite" className="text-sm font-semibold text-danger">
          {plan?.blocker}
        </p>
      </div>
    </Dialog>
  );
}
