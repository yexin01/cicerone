import { CircleCheck, Sparkles, TriangleAlert, X } from 'lucide-react';
import { Button, ExternalLink, IconButton, SandboxedHtml } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useTrip, useTripWarnings } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { countLabel, warningCounts } from '../../lib/trip/labels.ts';
import { allStops } from '../../lib/trip/selectors.ts';
import { isSafeHttpUrl } from '../../../shared/links.ts';
import { usePlanReports } from './planning.ts';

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

  const stops = allStops(trip);
  const confirmed = stops.filter((stop) => stop.activity.verification === 'verified').length;
  const unconfirmed = stops.length - confirmed;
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
        {stops.length > 0 ? (
          <li className="flex items-start gap-2">
            <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
            <span>
              {confirmed} of {countLabel(stops.length, 'stop')} matched to{' '}
              {demo ? 'the demo’s sample places' : 'real places'}
              {unconfirmed > 0 ? '. Check the others before you rely on them.' : '.'}
            </span>
          </li>
        ) : null}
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
