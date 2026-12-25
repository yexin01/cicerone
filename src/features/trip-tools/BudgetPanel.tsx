// Walking-skeleton version: the trip-tools workstream (U1b) replaces this file and keeps the props.
import { useState, type FormEvent } from 'react';
import { Badge, Button, EmptyState, Field, Input } from '../../components/ui/index.ts';
import { useTrip, useTripBudget, useTripMeta } from '../../lib/stores/trips.ts';
import { editTrip } from '../../lib/trip/signals.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import { formatMoney } from '../../../shared/format.ts';
import type { ActivityType } from '../../../shared/schemas.ts';

const TYPE_LABELS: Record<ActivityType, string> = {
  food: 'Food and drink',
  culture: 'Sights and culture',
  nature: 'Outdoors',
  transport: 'Getting around',
  leisure: 'Leisure',
  logistics: 'Arrival, stay and departure',
  blocked: 'Blocked time',
  custom: 'Other',
  shopping: 'Shopping',
  nightlife: 'Nightlife',
};

function BudgetForm({ tripId, amount, currency }: { tripId: string; amount: number; currency: string }) {
  const [text, setText] = useState(amount > 0 ? String(amount) : '');
  const value = Number(text);
  const valid = text.trim() !== '' && Number.isFinite(value) && value >= 0;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!valid || value === amount) return;
    editTrip(tripId, [{ op: 'update_trip', patch: { totalBudget: value } }], { label: 'Change budget' });
  };
  return (
    <form onSubmit={submit} className="flex items-end gap-2">
      <Field label={`Trip budget (${currency})`} className="flex-1">
        <Input inputMode="decimal" value={text} onChange={(event) => setText(event.target.value)} />
      </Field>
      <Button type="submit" variant="outline" disabled={!valid || value === amount}>
        Save budget
      </Button>
    </form>
  );
}

export function BudgetPanel({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  const budget = useTripBudget(tripId);
  const readOnly = useTripMeta(tripId)?.ephemeral === true;
  if (!trip || !budget) return null;
  const money = (value: number) => formatMoney(value, budget.currency);
  const byType = Object.entries(budget.byType).filter(([, total]) => total > 0) as Array<
    [ActivityType, number]
  >;

  return (
    <div className="flex flex-col gap-5 p-4 text-sm">
      <section aria-label="Totals" className="flex flex-col gap-1">
        <p className="text-title tabular">{money(budget.total)}</p>
        <p className="text-muted-foreground">
          Estimated for the whole party, {money(budget.perPerson)} per person.
        </p>
        {budget.hasBudget ? (
          <p className="flex flex-wrap items-center gap-2">
            <Badge tone={budget.overBudget ? 'danger' : 'success'}>
              {budget.overBudget
                ? `${money(-budget.remaining)} over budget`
                : `${money(budget.remaining)} left`}
            </Badge>
            <span className="text-muted-foreground">of {money(trip.totalBudget)}</span>
          </p>
        ) : (
          <p className="text-muted-foreground">No budget set.</p>
        )}
      </section>

      {readOnly ? null : (
        <BudgetForm
          key={trip.totalBudget}
          tripId={tripId}
          amount={trip.totalBudget}
          currency={budget.currency}
        />
      )}

      {budget.total === 0 ? (
        <EmptyState compact headingLevel={3} title="No costs yet" description="Stops have no prices." />
      ) : (
        <>
          <section aria-labelledby={`${tripId}-by-type`} className="flex flex-col gap-2">
            <h3 id={`${tripId}-by-type`} className="text-subheading">
              By kind
            </h3>
            <dl className="flex flex-col divide-y divide-border">
              {byType.map(([type, total]) => (
                <div key={type} className="flex justify-between gap-4 py-1.5">
                  <dt>{TYPE_LABELS[type]}</dt>
                  <dd className="tabular font-semibold">{money(total)}</dd>
                </div>
              ))}
            </dl>
          </section>
          <section aria-labelledby={`${tripId}-by-day`} className="flex flex-col gap-2">
            <h3 id={`${tripId}-by-day`} className="text-subheading">
              By day
            </h3>
            <dl className="flex flex-col divide-y divide-border">
              {budget.byDay.map(({ dayNumber, total }) => {
                const date = trip.days.find((d) => d.dayNumber === dayNumber)?.date;
                return (
                  <div key={dayNumber} className="flex justify-between gap-4 py-1.5">
                    <dt>
                      Day {dayNumber}
                      {date ? <span className="text-muted-foreground">, {formatDate(date)}</span> : null}
                    </dt>
                    <dd className="tabular font-semibold">{money(total)}</dd>
                  </div>
                );
              })}
            </dl>
          </section>
        </>
      )}
    </div>
  );
}
