/** What the trip costs: expected against the budget, by day and kind, and what has been paid. */

import { CircleAlert, CircleCheck, TriangleAlert, Wallet } from 'lucide-react';
import { useMemo } from 'react';
import { Badge, EmptyState, cn } from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTrip, useTripMeta } from '../../lib/stores/trips.ts';
import { countLabel } from '../../lib/trip/labels.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import { formatMoney } from '../../../shared/format.ts';
import type { ActivityType, Itinerary } from '../../../shared/schemas.ts';
import { AmountBars, Legend } from './budget/AmountBars.tsx';
import { breakdownOf, type Breakdown } from './budget/breakdown.ts';
import { BudgetForm } from './budget/BudgetForm.tsx';
import { Expenses } from './budget/Expenses.tsx';
import { HomeCurrency } from './budget/HomeCurrency.tsx';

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

export function BudgetPanel({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  return trip ? <Budget tripId={tripId} trip={trip} /> : null;
}

function Totals({ trip, breakdown }: { trip: Itinerary; breakdown: Breakdown }) {
  const { summary, unpriced } = breakdown;
  const money = (value: number) => formatMoney(value, summary.currency);
  const travelers = Math.max(1, trip.travelers ?? 1);
  const scale = Math.max(summary.total, trip.totalBudget);
  const paidShare = scale > 0 ? (Math.min(summary.actual, summary.total) / scale) * 100 : 0;
  const restShare = scale > 0 ? (Math.max(0, summary.total - summary.actual) / scale) * 100 : 0;

  return (
    <section aria-label="Totals" className="flex flex-col gap-2">
      <div>
        <p className="text-caption font-semibold text-muted-foreground">
          {summary.actual > 0 ? 'Paid and still expected' : 'Estimated cost'}
        </p>
        <p className="tabular text-title">{money(summary.total)}</p>
        <p className="text-muted-foreground">
          For {countLabel(travelers, 'traveler')}
          {travelers > 1 ? `, ${money(summary.perPerson)} each` : ''}
          {trip.days.length > 1 ? ` · about ${money(Math.round(summary.perDayAverage))} a day` : ''}
        </p>
        {unpriced > 0 ? (
          <p className="text-muted-foreground">
            {countLabel(unpriced, 'stop')} without a price {unpriced === 1 ? 'is' : 'are'} not included.
          </p>
        ) : null}
      </div>
      {summary.hasBudget ? (
        <>
          <div
            aria-hidden="true"
            className="relative flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-muted"
          >
            <div className="h-full bg-primary" style={{ width: `${paidShare}%` }} />
            <div
              className={cn('h-full', summary.overBudget ? 'bg-danger/60' : 'bg-primary/45')}
              style={{ width: `${restShare}%` }}
            />
            {summary.overBudget ? (
              <span
                className="absolute inset-y-0 border-l-2 border-foreground"
                style={{ left: `${(trip.totalBudget / scale) * 100}%` }}
              />
            ) : null}
          </div>
          <p className="flex flex-wrap items-center gap-2">
            <Badge
              tone={summary.overBudget ? 'danger' : 'success'}
              icon={
                summary.overBudget ? <CircleAlert aria-hidden="true" /> : <CircleCheck aria-hidden="true" />
              }
            >
              {summary.overBudget
                ? `${money(-summary.remaining)} over budget`
                : `${money(summary.remaining)} left`}
            </Badge>
            <span className="text-muted-foreground">
              of {money(trip.totalBudget)}
              {travelers > 1 ? ` (${money(trip.totalBudget / travelers)} each)` : ''}
              {summary.actual > 0 ? ` · ${money(summary.actual)} paid so far` : ''}
            </span>
          </p>
        </>
      ) : (
        <p className="text-muted-foreground">No budget set. Set one below to see what is left.</p>
      )}
    </section>
  );
}

function ByDay({ id, breakdown }: { id: string; breakdown: Breakdown }) {
  const { days, dailyShare, summary } = breakdown;
  const money = (value: number) => formatMoney(value, summary.currency);
  // Room to the right of the share line, so that it does not read as the edge of the chart.
  const max = Math.max((dailyShare ?? 0) * 1.08, ...days.flatMap((d) => [d.planned, d.paid, d.expected]));
  const anyPaid = days.some((d) => d.recorded > 0);
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="text-subheading">
        By day
      </h3>
      <Legend
        paid={anyPaid}
        marker={dailyShare === null ? undefined : `Even share of budget, ${money(Math.round(dailyShare))}`}
      />
      <ul className="flex flex-col gap-3">
        {days.map((day) => (
          <li key={day.dayNumber} className="flex flex-col gap-0.5">
            <p className="flex items-baseline justify-between gap-3">
              <span>
                Day {day.dayNumber}
                <span className="text-muted-foreground"> · {formatDate(day.date)}</span>
              </span>
              <span className="tabular font-semibold">{money(day.expected)}</span>
            </p>
            <AmountBars
              planned={day.planned}
              paid={day.paid}
              showPaid={day.recorded > 0}
              max={max}
              marker={dailyShare}
            />
            {day.recorded > 0 ? (
              <p className="tabular text-caption text-muted-foreground">
                Planned {money(day.planned)} · paid {money(day.paid)} for {countLabel(day.recorded, 'stop')}
              </p>
            ) : null}
            {day.overShare ? (
              <p className="flex items-center gap-1.5 text-caption text-warning">
                <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />
                Above an even share of your budget
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function ByKind({ id, breakdown }: { id: string; breakdown: Breakdown }) {
  const { types, summary } = breakdown;
  const money = (value: number) => formatMoney(value, summary.currency);
  const max = Math.max(0, ...types.flatMap((t) => [t.planned, t.paid, t.expected]));
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="text-subheading">
        By kind
      </h3>
      <Legend paid={types.some((t) => t.recorded > 0)} />
      <ul className="flex flex-col gap-3">
        {types.map((type) => (
          <li key={type.type} className="flex flex-col gap-0.5">
            <p className="flex items-baseline justify-between gap-3">
              <span>{TYPE_LABELS[type.type]}</span>
              <span className="tabular font-semibold">{money(type.expected)}</span>
            </p>
            <AmountBars planned={type.planned} paid={type.paid} showPaid={type.recorded > 0} max={max} />
            {type.recorded > 0 ? (
              <p className="tabular text-caption text-muted-foreground">
                Planned {money(type.planned)} · paid {money(type.paid)}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Budget({ tripId, trip }: { tripId: string; trip: Itinerary }) {
  const readOnly = useTripMeta(tripId)?.ephemeral === true;
  const home = useProfileStore((s) => s.profile.homeCurrency);
  const breakdown = useMemo(() => breakdownOf(trip), [trip]);
  const { summary } = breakdown;
  const empty = summary.total === 0 && summary.planned === 0;

  return (
    <div className="flex flex-col gap-6 p-4 text-sm">
      <Totals trip={trip} breakdown={breakdown} />
      {home && home !== summary.currency ? (
        <HomeCurrency
          currency={summary.currency}
          home={home}
          total={summary.total}
          budget={trip.totalBudget}
        />
      ) : null}
      {readOnly ? null : <BudgetForm tripId={tripId} amount={trip.totalBudget} currency={summary.currency} />}
      {empty ? (
        <EmptyState
          compact
          headingLevel={3}
          icon={<Wallet />}
          title="No costs yet"
          description="None of the stops has a price. Add what you pay as you go."
        />
      ) : (
        <>
          <ByDay id={`${tripId}-by-day`} breakdown={breakdown} />
          <ByKind id={`${tripId}-by-kind`} breakdown={breakdown} />
        </>
      )}
      <Expenses tripId={tripId} trip={trip} readOnly={readOnly} paid={summary.actual} />
      <p className="text-caption text-muted-foreground">
        Prices are estimates made while planning, not quotes. Fares count where the route provider gives one.
      </p>
    </div>
  );
}
