/** A day-by-day plan on paper: times and addresses first, no chrome, readable without colour. */

import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Printer } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { Page } from '../../app/layout/Page.tsx';
import { Button, EmptyState, LinkButton, useDocumentTitle } from '../../components/ui/index.ts';
import { useTrip, useTripMeta } from '../../lib/stores/trips.ts';
import { useDistanceUnits } from '../../lib/stores/ui.ts';
import { tripName } from '../../lib/trip/labels.ts';
import { toPrintModel, type PrintDay, type PrintModel, type PrintRow } from '../../../shared/exports.ts';
import { isSafeHttpUrl } from '../../../shared/links.ts';
import { sanitizeForSharing } from '../../../shared/storage.ts';
import { useBriefEntry } from '../brief/store.ts';
import { knownEmergencyNumber, printableUrl, unverifiedStops, usesOpenStreetMap } from './model/print.ts';
import { printRequested, printStarted } from './model/printRequest.ts';
import './print.css';

/** Long enough for the page to be drawn before the browser takes its picture of it. */
const PRINT_DELAY_MS = 250;

/** Opens the print dialog once, when the traveler came here to print. */
function usePrintWhenAsked(tripId: string) {
  useEffect(() => {
    if (!printRequested(tripId)) return;
    let current = true;
    const timer = setTimeout(() => {
      const fonts = 'fonts' in document ? document.fonts.ready : Promise.resolve();
      void fonts.then(() => {
        if (!current || !printRequested(tripId)) return;
        printStarted();
        window.print();
      });
    }, PRINT_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [tripId]);
}

function Stop({ row, unverified }: { row: PrintRow; unverified: boolean }) {
  return (
    <li className="print-stop grid grid-cols-1 gap-x-4 gap-y-0.5 py-3 sm:grid-cols-[7.5rem_minmax(0,1fr)] print:grid-cols-[30mm_minmax(0,1fr)] print:py-1.5">
      <p className="tabular text-[0.9375em] font-bold">{row.time}</p>
      <div className="flex min-w-0 flex-col gap-0.5 break-words">
        <h3 className="text-[1.0625em] leading-snug font-semibold">{row.title}</h3>
        {row.location ? <p className="font-medium">{row.location}</p> : null}
        {unverified ? <p className="font-semibold">Not verified: check that this place exists.</p> : null}
        {row.description ? <p className="text-muted-foreground">{row.description}</p> : null}
        {row.tips.map((tip, i) => (
          <p key={i} className="text-muted-foreground">
            Tip: {tip}
          </p>
        ))}
        {row.notes ? <p className="border-l-2 border-border-strong pl-2 italic">Note: {row.notes}</p> : null}
        {row.warnings.map((warning) => (
          <p key={warning} className="font-semibold">
            Check: {warning}
          </p>
        ))}
        {/* Side by side where there is room: a day of six stops should fit one sheet. */}
        <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-[0.875em]">
          {row.cost ? (
            <p className="font-semibold">
              {row.costIsEstimate ? 'About ' : ''}
              {row.cost}
            </p>
          ) : null}
          {row.travelToNext ? <p>Then: {row.travelToNext}</p> : null}
        </div>
        {row.mapsUrl && isSafeHttpUrl(row.mapsUrl) ? (
          <p className="text-[0.8125em] break-all text-muted-foreground">
            Map:{' '}
            <a href={row.mapsUrl} target="_blank" rel="noopener noreferrer" className="underline">
              {printableUrl(row.mapsUrl)}
            </a>
          </p>
        ) : null}
      </div>
    </li>
  );
}

function Day({ day, unverified }: { day: PrintDay; unverified: ReadonlySet<string> }) {
  return (
    <section aria-label={`Day ${day.dayNumber}`} className="print-day mt-8">
      <div className="print-day-head border-b-2 border-foreground pb-2">
        <h2 className="text-heading">
          <span className="mr-2 inline-block border-2 border-foreground px-1.5 text-[0.8em] leading-snug">
            Day {day.dayNumber}
          </span>
          {day.dateLabel}
          {day.title ? ` · ${day.title}` : ''}
        </h2>
        {day.city ? <p className="font-medium">{day.city}</p> : null}
        {day.summary ? <p className="text-muted-foreground">{day.summary}</p> : null}
      </div>
      {day.rows.length > 0 ? (
        <>
          <ol className="divide-y divide-border">
            {day.rows.map((row) => (
              <Stop key={row.id} row={row} unverified={unverified.has(row.id)} />
            ))}
          </ol>
          {day.cost ? (
            <p className="border-t border-border pt-1.5 text-right text-[0.875em] font-semibold">
              Day total: about {day.cost}
            </p>
          ) : null}
        </>
      ) : (
        <p className="py-3 text-muted-foreground">Nothing planned yet.</p>
      )}
    </section>
  );
}

function Facts({ model, emergency }: { model: PrintModel; emergency: string | undefined }) {
  const { totals } = model;
  const cost = totals.cost
    ? [
        totals.cost,
        totals.perPerson ? `${totals.perPerson} per person` : '',
        totals.budget ? `budget ${totals.budget}` : '',
        totals.overBudget ? 'over budget' : '',
      ]
    : [totals.budget];
  const rows = [
    ...model.logistics,
    { label: 'Emergency number', value: emergency },
    { label: totals.cost ? 'Estimated cost' : 'Budget', value: cost.filter(Boolean).join(' · ') },
  ].filter(({ value }) => value);
  if (rows.length === 0) return null;
  return (
    <dl className="print-facts mt-4 grid gap-x-4 gap-y-1 border-y border-border-strong py-3 sm:grid-cols-[9rem_minmax(0,1fr)] print:grid-cols-[34mm_minmax(0,1fr)]">
      {rows.map(({ label, value }) => (
        <div key={label} className="contents">
          <dt className="font-semibold">{label}</dt>
          <dd className="break-words max-sm:mb-1.5 print:mb-0">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function PrintPage({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  const shared = useTripMeta(tripId)?.ephemeral === true;
  const units = useDistanceUnits();
  const queryClient = useQueryClient();
  const { saved } = useBriefEntry(tripId);
  // Only our own text and open data go on paper: it cannot expire.
  const printable = useMemo(() => (trip ? sanitizeForSharing(trip) : null), [trip]);
  const model = useMemo(() => (printable ? toPrintModel(printable, { units }) : null), [printable, units]);
  useDocumentTitle(trip ? tripName(trip) : null);
  usePrintWhenAsked(tripId);

  if (!trip || !printable || !model) {
    return (
      <Page width="narrow">
        <h1 tabIndex={-1} className="text-title">
          We could not find that trip
        </h1>
        <EmptyState title="Nothing to print" action={<LinkButton to="/trips">My trips</LinkButton>} />
      </Page>
    );
  }
  const unverified = unverifiedStops(printable);
  const emergency = knownEmergencyNumber(queryClient.getQueriesData({ queryKey: ['brief'] }), saved, trip);
  const stops = model.days.reduce((n, day) => n + day.rows.length, 0);
  const backIcon = <ArrowLeft aria-hidden="true" className="size-4" />;

  return (
    <Page width="default" className="print-page max-w-3xl gap-4 sm:gap-5">
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        {shared ? (
          // A shared trip has no page of its own to go back to by address.
          <Button variant="outline" leadingIcon={backIcon} onClick={() => window.history.back()}>
            Back to the plan
          </Button>
        ) : (
          <LinkButton to={`/trip/${tripId}`} variant="outline" leadingIcon={backIcon}>
            Back to the plan
          </LinkButton>
        )}
        <Button
          leadingIcon={<Printer aria-hidden="true" className="size-4" />}
          onClick={() => window.print()}
        >
          Print or save as PDF
        </Button>
        <p className="basis-full text-caption text-muted-foreground">
          {stops === 0
            ? 'This trip has no stops yet, so there is little to print.'
            : `Each day starts on a new page. ${shared ? 'This prints what the sender shared.' : 'Your notes and bookings are included.'}`}
        </p>
      </div>

      <article className="print-sheet rounded-xl border border-border p-5 text-sm shadow-md sm:p-10">
        <header className="break-words">
          <h1 tabIndex={-1} className="text-title">
            {model.title}
          </h1>
          <p className="mt-1 font-medium">{model.subtitle}</p>
          {model.summary ? <p className="mt-2 text-muted-foreground">{model.summary}</p> : null}
        </header>
        <Facts model={model} emergency={emergency} />
        {model.days.map((day) => (
          <Day key={day.dayNumber} day={day} unverified={unverified} />
        ))}
        <footer className="mt-8 border-t border-border pt-2 text-caption text-muted-foreground">
          <p>
            Times are local to the destination. Amounts marked “about” are estimates. Check opening hours
            before you go.
          </p>
          {printable.generatedBy?.mode === 'mock' ? (
            <p>Made with demo data: the places, hours and travel times here are made up.</p>
          ) : null}
          {usesOpenStreetMap(printable) ? <p>Places and routes © OpenStreetMap contributors.</p> : null}
        </footer>
      </article>
    </Page>
  );
}
