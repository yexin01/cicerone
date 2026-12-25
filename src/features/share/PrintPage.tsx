// Walking-skeleton version: the sharing workstream (U7a) replaces this file and keeps the props.
import { ArrowLeft, Printer } from 'lucide-react';
import { Page } from '../../app/layout/Page.tsx';
import { Button, EmptyState, LinkButton } from '../../components/ui/index.ts';
import { useTrip } from '../../lib/stores/trips.ts';
import { useDistanceUnits } from '../../lib/stores/ui.ts';
import { toPrintModel } from '../../../shared/exports.ts';

export function PrintPage({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  const units = useDistanceUnits();
  if (!trip) {
    return (
      <Page width="narrow">
        <h1 tabIndex={-1} className="text-title">
          We could not find that trip
        </h1>
        <EmptyState title="Nothing to print" action={<LinkButton to="/trips">My trips</LinkButton>} />
      </Page>
    );
  }
  const model = toPrintModel(trip, { units });
  return (
    <Page width="narrow">
      <div className="flex flex-wrap gap-2 print:hidden">
        <LinkButton
          to={`/trip/${tripId}`}
          variant="outline"
          leadingIcon={<ArrowLeft aria-hidden="true" className="size-4" />}
        >
          Back to the plan
        </LinkButton>
        <Button
          leadingIcon={<Printer aria-hidden="true" className="size-4" />}
          onClick={() => window.print()}
        >
          Print
        </Button>
      </div>
      <header className="flex flex-col gap-1">
        <h1 tabIndex={-1} className="text-title">
          {model.title}
        </h1>
        <p className="text-muted-foreground">{model.subtitle}</p>
        {model.summary ? <p>{model.summary}</p> : null}
      </header>
      {model.logistics.length > 0 ? (
        <dl className="flex flex-col gap-1 text-sm">
          {model.logistics.map((line) => (
            <div key={line.label} className="flex gap-2">
              <dt className="font-semibold">{line.label}</dt>
              <dd>{line.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {model.days.map((day) => (
        <section key={day.dayNumber} aria-label={`Day ${day.dayNumber}`} className="flex flex-col gap-2">
          <h2 className="border-b border-foreground pb-1 text-heading">
            Day {day.dayNumber}, {day.dateLabel}: {day.title}
          </h2>
          <ol className="flex flex-col divide-y divide-border">
            {day.rows.map((row) => (
              <li key={row.id} className="flex break-inside-avoid gap-3 py-2 text-sm">
                <span className="tabular w-28 shrink-0 font-mono">{row.time}</span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-semibold">{row.title}</span>
                  <span className="text-muted-foreground">
                    {[row.location, row.cost && `${row.cost}${row.costIsEstimate ? ' (estimate)' : ''}`]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  {row.notes ? <span>{row.notes}</span> : null}
                  {row.travelToNext ? (
                    <span className="text-muted-foreground">Then {row.travelToNext}</span>
                  ) : null}
                </span>
              </li>
            ))}
          </ol>
        </section>
      ))}
      <p className="text-sm font-semibold">
        Total {model.totals.cost}
        {model.totals.budget ? ` of a ${model.totals.budget} budget` : ''}
      </p>
    </Page>
  );
}
