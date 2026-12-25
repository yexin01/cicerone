// Walking-skeleton version: the briefing workstream (U6) replaces this file and keeps the props.
import {
  Button,
  Callout,
  ErrorState,
  ExternalLink,
  LoadingBlock,
  SandboxedHtml,
} from '../../components/ui/index.ts';
import { useBrief } from '../../lib/api/queries.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTrip } from '../../lib/stores/trips.ts';
import { tripDateRange } from '../../lib/trip/selectors.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import type { GroundedAnswer } from '../../../shared/api.ts';

function List({ title, items }: { title: string; items: string[] | undefined }) {
  if (!items?.length) return null;
  return (
    <section aria-label={title} className="flex flex-col gap-1.5">
      <h3 className="text-subheading">{title}</h3>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

/** "Live updates": view-time only and shown exactly as the search returned them. */
function Live({ answer }: { answer: GroundedAnswer }) {
  const html = answer.grounding.searchEntryPointHtml;
  return (
    <section aria-label="Live updates" className="flex flex-col gap-2 rounded-lg border border-info p-3">
      <h3 className="text-subheading">Live updates</h3>
      <p className="whitespace-pre-wrap">{answer.text}</p>
      <ol
        aria-label="Sources of the live updates"
        className="flex list-decimal flex-col gap-2 pl-5 text-caption"
      >
        {answer.grounding.sources.map((source) => (
          <li key={source.url}>
            <ExternalLink href={source.url} showHost>
              {source.title}
            </ExternalLink>
          </li>
        ))}
      </ol>
      {html ? <SandboxedHtml html={html} title="Google Search Suggestions" /> : null}
      <p className="text-xs text-muted-foreground">
        Retrieved <time dateTime={answer.generatedAt}>{new Date(answer.generatedAt).toLocaleString()}</time>
      </p>
    </section>
  );
}

export function BriefPanel({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  const homeCurrency = useProfileStore((s) => s.profile.homeCurrency);
  const range = trip ? tripDateRange(trip) : null;
  const query = useBrief(
    trip
      ? {
          destination: trip.destination.slice(0, 200),
          ...(trip.countryCode?.length === 2 ? { countryCode: trip.countryCode } : {}),
          ...(trip.center ? { location: trip.center } : {}),
          ...(range ? { startDate: range.start, endDate: range.end } : {}),
          ...(homeCurrency ? { homeCurrency } : {}),
        }
      : null,
  );
  if (!trip) return null;
  if (query.isPending) return <LoadingBlock label="Preparing your briefing" />;
  if (query.isError) {
    return (
      <div className="p-4">
        <ErrorState
          compact
          title="No briefing right now"
          message={query.error.message}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      </div>
    );
  }
  const { brief, live, advice } = query.data;
  const facts: Array<[string, string]> = [];
  const add = (label: string, value: string | undefined) => {
    if (value) facts.push([label, value]);
  };
  add('Country', brief.countryName);
  add('Languages', brief.languages?.join(', '));
  add('Currency', brief.currency && [brief.currency.code, brief.currency.name].filter(Boolean).join(', '));
  add('Time zone', brief.timeZone);
  add('Plug types', brief.plugTypes?.join(', '));
  add('Driving side', brief.drivingSide);
  add('Emergency number', brief.emergencyNumber);

  return (
    <div className="flex flex-col gap-4 p-4 text-sm">
      <p>{brief.summary}</p>
      {advice === 'unavailable' ? (
        <Callout
          tone="info"
          title="Only the facts for now"
          action={
            <Button
              size="sm"
              variant="outline"
              loading={query.isFetching}
              onClick={() => void query.refetch()}
            >
              Try again
            </Button>
          }
        >
          Tips, etiquette and packing advice could not be written this time.
        </Callout>
      ) : null}
      {live ? <Live answer={live} /> : null}
      {facts.length > 0 ? (
        <dl className="flex flex-col divide-y divide-border">
          {facts.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-4 py-1.5">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="text-right font-medium">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {brief.entryNote ? (
        <Callout tone="warning" title="Entry rules">
          {brief.entryNote} Check official sources before you travel.
        </Callout>
      ) : null}
      <List
        title="Holidays during your trip"
        items={brief.holidays?.map((h) => `${formatDate(h.date)}: ${h.name}`)}
      />
      {brief.tipping ? <List title="Tipping" items={[brief.tipping]} /> : null}
      <List title="Getting around" items={brief.transportTips} />
      <List title="Safety" items={brief.safetyTips} />
      <List title="Etiquette" items={brief.etiquette} />
      <List title="Useful phrases" items={brief.phrases?.map((p) => `${p.phrase}: ${p.translation}`)} />
      <List title="Packing" items={brief.packing} />
      {brief.sources.length > 0 ? (
        <section aria-label="Sources" className="flex flex-col gap-1.5">
          <h3 className="text-subheading">Sources</h3>
          <ul className="flex flex-col gap-2">
            {brief.sources.map((source) => (
              <li key={source.url}>
                <ExternalLink href={source.url} showHost>
                  {source.title}
                </ExternalLink>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
