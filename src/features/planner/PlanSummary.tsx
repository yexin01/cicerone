import { CircleCheck, CircleDashed, Sparkles, TriangleAlert, X } from 'lucide-react';
import { Button, ExternalLink, IconButton, SandboxedHtml } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useTrip, useTripWarnings } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { countLabel, warningCounts } from '../../lib/trip/labels.ts';
import { placesOf, type Places } from '../../lib/trip/selectors.ts';
import { isSafeHttpUrl } from '../../../shared/links.ts';
import { usePlanReports } from './planning.ts';

/** The check mark is for a plan in which every place was found, not for having looked. */
function PlacesLine({ places, demo }: { places: Places; demo: boolean }) {
  const { total, verified, ambiguous } = places;
  const icon = 'mt-0.5 size-4 shrink-0';
  const rest = verified > 0 ? 'the others' : total === 1 ? 'it' : 'them';
  return (
    <li className="flex items-start gap-2">
      {verified === total ? (
        <CircleCheck aria-hidden="true" className={`${icon} text-success`} />
      ) : verified + ambiguous > 0 ? (
        <CircleDashed aria-hidden="true" className={`${icon} text-info`} />
      ) : (
        <TriangleAlert aria-hidden="true" className={`${icon} text-warning`} />
      )}
      <span>
        {verified} of {countLabel(total, 'stop')} matched to{' '}
        {demo ? 'the demo’s sample places' : 'real places'}.
        {ambiguous > 0 ? ` ${ambiguous} located, but the name could not be compared.` : ''}
        {verified < total ? ` Check ${rest} before you rely on ${rest === 'it' ? 'it' : 'them'}.` : ''}
      </span>
    </li>
  );
}

/**
 * Shown on a trip that was just planned: what was done, what could be confirmed and what is still
 * worth a look. Everything comes from the run and the saved trip.
 */
export function PlanSummary({ tripId }: { tripId: string }) {
  const report = usePlanReports((s) => (Object.hasOwn(s.reports, tripId) ? s.reports[tripId] : undefined));
  const trip = useTrip(tripId);
  const { attention } = warningCounts(useTripWarnings(tripId));
  const demo = useCapabilities().mode === 'demo';
  if (!report || !trip) return null;

  const places = placesOf(trip);
  const sources = report.grounding?.sources.filter((source) => isSafeHttpUrl(source.url)) ?? [];
  const suggestions = report.grounding?.searchEntryPointHtml;

  const dismiss = () => {
    usePlanReports.getState().forget(tripId);
    const heading = document.querySelector<HTMLElement>('main h1');
    heading?.setAttribute('tabindex', '-1');
    heading?.focus({ preventScroll: true });
  };

  return (
    <section
      aria-labelledby="plan-summary-title"
      className="mx-3 mt-3 flex flex-col gap-2 rounded-xl border border-border bg-surface p-4 text-sm sm:mx-4 sm:mt-4"
    >
      <div className="flex items-start gap-2">
        <Sparkles aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
        <h2 id="plan-summary-title" className="min-w-0 flex-1 text-sm font-semibold">
          What Cicerone did
        </h2>
        <IconButton label="Dismiss plan summary" size="sm" className="-m-1.5" onClick={dismiss}>
          <X />
        </IconButton>
      </div>
      {report.changeSummary ? <p className="break-words">{report.changeSummary}</p> : null}
      <ul className="flex flex-col gap-1.5">
        {places.total > 0 ? <PlacesLine places={places} demo={demo || places.sample} /> : null}
        {attention > 0 ? (
          <li className="flex items-start gap-2">
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
            <span className="flex flex-col items-start gap-1">
              {countLabel(attention, 'thing')} to double-check.
              <Button size="sm" variant="outline" onClick={() => useUiStore.getState().openPanel('health')}>
                Show what to check
              </Button>
            </span>
          </li>
        ) : null}
      </ul>
      {sources.length > 0 ? (
        <div className="text-caption">
          <p className="text-muted-foreground">Sources used</p>
          <ul className="flex flex-col">
            {sources.map((source) => (
              <li key={source.url}>
                <ExternalLink href={source.url} showHost>
                  {source.title}
                </ExternalLink>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {suggestions ? <SandboxedHtml html={suggestions} title="Google Search suggestions" /> : null}
    </section>
  );
}
