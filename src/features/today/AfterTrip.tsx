/** After the trip: what got done, and what it cost against what was planned. */

import { Card, LinkButton } from '../../components/ui/index.ts';
import { countLabel } from '../../lib/trip/labels.ts';
import { computeBudget } from '../../../shared/engine/budget.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import { formatMoney } from '../../../shared/format.ts';
import type { Itinerary } from '../../../shared/schemas.ts';

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-caption text-muted-foreground">{label}</dt>
      <dd className="tabular text-heading">{value}</dd>
    </div>
  );
}

export function AfterTrip({ trip, done }: { trip: Itinerary; done: ReadonlySet<string> }) {
  const stops = trip.days.flatMap((d) => d.activities).filter((a) => a.type !== 'blocked');
  const ticked = stops.filter((a) => done.has(a.id)).length;
  const budget = computeBudget(trip);
  const recorded = stops.filter((a) => a.actualCost !== undefined).length;
  const money = (amount: number) => formatMoney(amount, budget.currency);

  return (
    <div className="flex flex-col gap-6">
      <Card className="flex flex-col gap-4 p-5">
        <h2 className="text-title">Welcome back from {trip.destination}</h2>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Figure
            label={ticked > 0 ? 'Stops done' : 'Stops planned'}
            value={ticked > 0 ? `${ticked} of ${stops.length}` : String(stops.length)}
          />
          <Figure
            label={recorded > 0 ? `Spent (${countLabel(recorded, 'cost')} noted)` : 'Spent'}
            value={recorded > 0 ? money(budget.actual) : 'Not noted'}
          />
          <Figure label="Plan estimated" value={money(budget.planned)} />
          {budget.hasBudget ? <Figure label="Budget" value={money(trip.totalBudget ?? 0)} /> : null}
        </dl>
        {budget.hasBudget ? (
          <p className="text-sm">
            {recorded > 0
              ? `With estimates where no cost was noted, the trip came to about ${money(budget.total)}: `
              : `Going by the estimates, the trip came to about ${money(budget.total)}: `}
            {budget.overBudget
              ? `${money(-budget.remaining)} over budget.`
              : `${money(budget.remaining)} under budget.`}
          </p>
        ) : null}
      </Card>

      <section aria-labelledby="day-by-day" className="flex flex-col gap-2">
        <h2 id="day-by-day" className="border-b border-border pb-2">
          Day by day
        </h2>
        <ul className="flex flex-col divide-y divide-border">
          {trip.days.map((day) => {
            const planned = day.activities.filter((a) => a.type !== 'blocked');
            const count = planned.filter((a) => done.has(a.id)).length;
            return (
              <li key={day.dayNumber} className="flex justify-between gap-4 py-2.5">
                <span className="min-w-0">
                  Day {day.dayNumber}, {formatDate(day.date)}
                  {day.title ? <span className="text-muted-foreground"> · {day.title}</span> : null}
                </span>
                <span className="tabular shrink-0 text-muted-foreground">
                  {ticked > 0 ? `${count} of ${planned.length} done` : `${planned.length} stops`}
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <LinkButton to="/plan" className="self-start">
        Plan another trip
      </LinkButton>
    </div>
  );
}
