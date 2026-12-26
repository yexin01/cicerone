/** Quick entry of what things actually cost. */

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { editWithUndo } from '../../../components/trip/undo.ts';
import { Button, Collapsible, Input } from '../../../components/ui/index.ts';
import { countLabel } from '../../../lib/trip/labels.ts';
import { dayForDate, destinationNow, isPriceKnown } from '../../../lib/trip/selectors.ts';
import { parseLocalizedNumber } from '../../../../shared/currency.ts';
import { formatDate } from '../../../../shared/engine/time.ts';
import { formatMoney } from '../../../../shared/format.ts';
import type { Activity, Itinerary } from '../../../../shared/schemas.ts';

function PaidForm({
  tripId,
  activity,
  currency,
  onClose,
}: {
  tripId: string;
  activity: Activity;
  currency: string;
  onClose: () => void;
}) {
  const start = activity.actualCost ?? activity.estimatedCost;
  const [text, setText] = useState(start === undefined ? '' : String(start));
  const value = parseLocalizedNumber(text);
  const removing = text.trim() === '' && activity.actualCost !== undefined;
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.select(), []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (value === null && !removing) return;
    if (value !== (activity.actualCost ?? null)) {
      editWithUndo(
        tripId,
        [{ op: 'update_activity', activityId: activity.id, patch: { actualCost: value } }],
        {
          label: `Paid for ${activity.title}`,
          title:
            value === null
              ? `Removed what you paid for ${activity.title}`
              : `Recorded ${formatMoney(value, currency)} for ${activity.title}`,
        },
      );
    }
    onClose();
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    // Only this field closes, not the panel around it.
    event.stopPropagation();
    event.preventDefault();
    onClose();
  };

  return (
    <form onSubmit={submit} className="flex w-full flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          ref={input}
          inputMode="decimal"
          autoFocus
          aria-label={`Paid for ${activity.title} (${currency})`}
          aria-invalid={text.trim() !== '' && value === null ? true : undefined}
          value={text}
          trailing={currency}
          wrapperClassName="w-36"
          className="pr-12"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={escape}
        />
        <Button type="submit" size="sm" disabled={value === null && !removing}>
          Save
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
      {activity.actualCost === undefined ? null : (
        <p className="text-caption text-muted-foreground">Empty the field to remove the recorded amount.</p>
      )}
    </form>
  );
}

function Row({
  tripId,
  activity,
  currency,
  readOnly,
}: {
  tripId: string;
  activity: Activity;
  currency: string;
  readOnly: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const returned = useRef(false);
  useEffect(() => {
    if (editing) returned.current = true;
    else if (returned.current) button.current?.focus();
  }, [editing]);
  const money = (amount: number) => formatMoney(amount, currency);
  const paid = activity.actualCost;

  return (
    <li className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
      <span className="min-w-0 flex-1">
        <span className="block break-words">{activity.title}</span>
        <span className="tabular block text-caption text-muted-foreground">
          {!isPriceKnown(activity)
            ? 'No estimate'
            : activity.estimatedCost === 0
              ? 'Estimated as free'
              : `Estimate ${money(activity.estimatedCost)}`}
          {paid === undefined ? '' : ' · '}
          {paid === undefined ? null : (
            <span className="font-semibold text-foreground">Paid {money(paid)}</span>
          )}
        </span>
      </span>
      {readOnly ? null : editing ? (
        <PaidForm tripId={tripId} activity={activity} currency={currency} onClose={() => setEditing(false)} />
      ) : (
        <Button
          ref={button}
          size="sm"
          variant="ghost"
          aria-label={
            paid === undefined
              ? `Add paid amount for ${activity.title}`
              : `Change what you paid for ${activity.title}`
          }
          onClick={() => setEditing(true)}
        >
          {paid === undefined ? 'Add paid' : 'Change'}
        </Button>
      )}
    </li>
  );
}

export function Expenses({
  tripId,
  trip,
  readOnly,
  paid,
}: {
  tripId: string;
  trip: Itinerary;
  readOnly: boolean;
  paid: number;
}) {
  const recorded = trip.days.flatMap((d) => d.activities).filter((a) => a.actualCost !== undefined).length;
  // While traveling, today is what one wants to fill in.
  const today = dayForDate(trip, destinationNow(trip).date)?.dayNumber;
  const first = today ?? trip.days.find((d) => d.activities.length > 0)?.dayNumber;
  if (readOnly && recorded === 0) return null;

  return (
    <section aria-labelledby={`${tripId}-paid`} className="flex flex-col gap-2">
      <h3 id={`${tripId}-paid`} className="text-subheading">
        What you paid
      </h3>
      <p className="text-muted-foreground">
        {recorded === 0
          ? 'Nothing recorded yet. Add amounts as you go and they replace the estimates.'
          : `${formatMoney(paid, trip.currency)} recorded for ${countLabel(recorded, 'stop')}.`}
      </p>
      <div className="flex flex-col divide-y divide-border">
        {trip.days
          .filter((d) => d.activities.length > 0)
          .map((day) => (
            <Collapsible
              key={day.dayNumber}
              defaultOpen={day.dayNumber === first}
              title={
                <span>
                  Day {day.dayNumber}{' '}
                  <span className="font-normal text-muted-foreground">· {formatDate(day.date)}</span>
                </span>
              }
              contentClassName="pt-0 pb-2"
            >
              <ul className="flex flex-col divide-y divide-border">
                {day.activities.map((activity) => (
                  <Row
                    key={activity.id}
                    tripId={tripId}
                    activity={activity}
                    currency={trip.currency}
                    readOnly={readOnly}
                  />
                ))}
              </ul>
            </Collapsible>
          ))}
      </div>
    </section>
  );
}
