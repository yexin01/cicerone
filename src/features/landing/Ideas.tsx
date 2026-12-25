/** The destinations suggested by "Get inspired". One tap opens the planner with one of them. */

import { Sun, Wallet } from 'lucide-react';
import type { RefObject } from 'react';
import { useLocation } from 'wouter';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  ExternalLink,
  SandboxedHtml,
  Skeleton,
} from '../../components/ui/index.ts';
import { useInspire } from '../../lib/api/queries.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { countLabel } from '../../lib/trip/labels.ts';
import { formatMoney } from '../../../shared/format.ts';
import { INTEREST_OPTIONS } from '../../../shared/profile.ts';
import { isSafeHttpUrl, wikimediaImageCredit } from '../../../shared/links.ts';
import type { DestinationIdea } from '../../../shared/schemas.ts';
import { startFromIdea } from '../planner/index.ts';
import { TripCover } from '../trips/index.ts';
import { useInspireStore, type InspireForm } from './inspireStore.ts';

const EXCLUDE_LIMIT = 30;

/** Tags arrive as plain words or as interest ids ("local_life"). */
const tagLabel = (tag: string) => INTEREST_OPTIONS.find((o) => o.id === tag)?.label ?? tag;

function Idea({ idea, form }: { idea: DestinationIdea; form: InspireForm }) {
  const [, navigate] = useLocation();
  const homeCurrency = useProfileStore((s) => s.profile.homeCurrency);
  const credit = wikimediaImageCredit(idea.imageUrl);
  const where = [idea.destination, idea.country].filter(Boolean).join(', ');

  const plan = () => {
    startFromIdea(idea, {
      days: form.days,
      month: form.month,
      budget: form.budget,
      currency: form.currency ?? (homeCurrency || 'EUR'),
      wanted: form.vibes.join(', '),
    });
    navigate('/plan');
  };

  return (
    <Card as="li" className="flex flex-col overflow-hidden">
      <TripCover destination={idea.destination} imageUrl={idea.imageUrl} className="h-32" />
      <div className="flex flex-1 flex-col gap-2 p-4 text-sm">
        {credit ? (
          <p className="-mt-2 text-xs text-muted-foreground">
            Image:{' '}
            <ExternalLink href={credit.url} showHost={false}>
              {credit.name}
            </ExternalLink>
          </p>
        ) : null}
        <h3 className="text-subheading break-words">{where}</h3>
        <p className="font-medium">{idea.tagline}</p>
        <p className="text-muted-foreground">
          <span className="font-semibold text-foreground">Why it fits you: </span>
          {idea.why}
        </p>
        {idea.bestFor.length > 0 ? (
          <ul aria-label="Best for" className="flex flex-wrap gap-1.5">
            {idea.bestFor.map((tag) => (
              <li key={tag}>
                <Badge>{tagLabel(tag)}</Badge>
              </li>
            ))}
          </ul>
        ) : null}
        {idea.weatherNote ? (
          <p className="flex items-start gap-2">
            <Sun aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span>{idea.weatherNote}</span>
          </p>
        ) : null}
        {idea.estimatedDailyBudget && idea.currency ? (
          <p className="flex items-start gap-2">
            <Wallet aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span>
              {formatMoney(idea.estimatedDailyBudget, idea.currency)} per person a day{' '}
              <Badge variant="outline" tone="warning">
                Estimate
              </Badge>
            </span>
          </p>
        ) : null}
        <Button
          className="mt-auto self-start"
          aria-label={`Plan this trip: ${idea.destination}`}
          onClick={plan}
        >
          Plan this trip
        </Button>
      </div>
    </Card>
  );
}

export function Ideas({ headingRef }: { headingRef: RefObject<HTMLHeadingElement | null> }) {
  const asked = useInspireStore((s) => s.asked);
  const ask = useInspireStore((s) => s.ask);
  const { data, error, isFetching, refetch } = useInspire(asked?.request ?? null);
  if (!asked) return null;

  const { request, form } = asked;
  const excluded = request.exclude ?? [];
  const ideas = data?.ideas ?? [];
  const sources = data?.grounding?.sources.filter((source) => isSafeHttpUrl(source.url)) ?? [];
  const suggestions = data?.grounding?.searchEntryPointHtml;
  // The button that was pressed goes away while the answer is on its way: keep the place.
  const stay = () => headingRef.current?.focus();
  const again = () => {
    const seen = [...new Set([...excluded, ...ideas.map((idea) => idea.destination)])];
    stay();
    ask({ form, request: { ...request, exclude: seen.slice(-EXCLUDE_LIMIT) } });
  };
  const startOver = () => {
    stay();
    ask({ form, request: { ...request, exclude: [] } });
  };
  const retry = () => {
    stay();
    void refetch();
  };

  return (
    <section aria-labelledby="ideas-title" className="flex flex-col gap-4">
      <h2 id="ideas-title" ref={headingRef} tabIndex={-1} className="scroll-mt-20">
        Ideas for you
      </h2>
      <p role="status" className="sr-only">
        {isFetching ? 'Looking for ideas' : data ? `${countLabel(ideas.length, 'idea')} found` : ''}
      </p>
      {isFetching ? (
        <div aria-hidden="true" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-80 rounded-xl" />
          ))}
        </div>
      ) : error ? (
        <ErrorState title="No ideas right now" message={error.message} onRetry={retry} />
      ) : ideas.length === 0 ? (
        <EmptyState
          headingLevel={3}
          title={excluded.length > 0 ? 'No more ideas for that' : 'Nothing matched'}
          description="Change what you are after, or start over."
          action={
            excluded.length > 0 ? (
              <Button variant="outline" onClick={startOver}>
                Start over
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <ul aria-label="Destination ideas" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {ideas.map((idea) => (
              <Idea key={idea.destination} idea={idea} form={form} />
            ))}
          </ul>
          <Button variant="outline" className="self-start" onClick={again}>
            Show me different ones
          </Button>
          {sources.length > 0 ? (
            <ul aria-label="Sources" className="flex flex-col text-caption">
              {sources.map((source) => (
                <li key={source.url}>
                  <ExternalLink href={source.url} showHost>
                    {source.title}
                  </ExternalLink>
                </li>
              ))}
            </ul>
          ) : null}
          {suggestions ? <SandboxedHtml html={suggestions} title="Google Search suggestions" /> : null}
        </>
      )}
    </section>
  );
}
