/** How much of the plan has been checked against real places, and checking it again. */

import { CircleCheck, CircleDashed, RefreshCw, TriangleAlert } from 'lucide-react';
import { useId, useRef } from 'react';
import { Button, Callout, Progress, cn } from '../../../components/ui/index.ts';
import { useOnlineStatus } from '../../../lib/hooks/useOnlineStatus.ts';
import { cancelHydration, type HydrationState } from '../../../lib/trip/hydrate.ts';
import { countLabel } from '../../../lib/trip/labels.ts';
import { recheckTrip, type CheckChange, type RecheckResult } from './checked.ts';
import type { Places } from '../../../lib/trip/selectors.ts';
import type { CheckLine } from './report.ts';

/** "today at 14:02", "yesterday at 09:10", "on 4 May". */
function checkedWhen(iso: string, now: Date): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(at);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (at.toDateString() === now.toDateString()) return `today at ${time}`;
  if (at.toDateString() === yesterday.toDateString()) return `yesterday at ${time}`;
  return `on ${new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(at)}`;
}

const TONES: Record<CheckChange['tone'], string> = {
  bad: 'border-l-danger',
  good: 'border-l-success',
  info: 'border-l-info',
};

function Changes({ result }: { result: RecheckResult }) {
  if (result.changes.length === 0) {
    return (
      <p role="status" className="text-muted-foreground">
        Nothing changed since the previous check.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <p role="status" className="font-semibold">
        {countLabel(result.changes.length, 'change')} since the previous check
      </p>
      <ul className="flex flex-col gap-2">
        {result.changes.map((change) => (
          <li
            key={`${change.activityId}|${change.text}`}
            className={cn('border-l-2 pl-3', TONES[change.tone])}
          >
            <p className="font-semibold break-words">
              Day {change.dayNumber}, {change.title}
            </p>
            <p className="break-words text-muted-foreground">{change.text}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PlacesIcon({ places: { total, verified, ambiguous } }: { places: Places }) {
  const icon = 'mt-0.5 size-4 shrink-0';
  if (verified === total) return <CircleCheck aria-hidden="true" className={cn(icon, 'text-success')} />;
  if (verified + ambiguous > 0) return <CircleDashed aria-hidden="true" className={cn(icon, 'text-info')} />;
  return <TriangleAlert aria-hidden="true" className={cn(icon, 'text-warning')} />;
}

export interface VerificationProps {
  tripId: string;
  readOnly: boolean;
  places: Places;
  lines: CheckLine[];
  hydration: HydrationState | undefined;
  result: RecheckResult | undefined;
  checkedAt: string | null | undefined;
  now: Date;
}

export function Verification({
  tripId,
  readOnly,
  places,
  lines,
  hydration,
  result,
  checkedAt,
  now,
}: VerificationProps) {
  const id = useId();
  const online = useOnlineStatus();
  const recheck = useRef<HTMLButtonElement>(null);
  const checking = hydration?.status === 'checking';
  const hours = lines.find((l) => l.id === 'hours');
  const travel = lines.find((l) => l.id === 'travel');
  const facts = [
    places.sources.length ? `Places from ${places.sources.join(' and ')}` : '',
    places.ambiguous ? `${places.ambiguous} located, name not compared` : '',
  ].filter(Boolean);

  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h3 id={id} className="text-subheading">
        Verification
      </h3>
      <div className="flex flex-col gap-2.5 rounded-lg bg-muted p-3">
        {places.total === 0 ? (
          <p className="font-semibold">None of your stops is a place to look up</p>
        ) : (
          <p className="flex items-start gap-2 font-semibold">
            <PlacesIcon places={places} />
            {places.verified} of {countLabel(places.total, 'stop')} matched to a{' '}
            {places.sample ? 'sample' : 'real'} place
          </p>
        )}
        {facts.length ? <p className="text-caption text-muted-foreground">{facts.join(' · ')}</p> : null}
        <dl className="flex flex-col gap-1.5">
          {[hours, travel].map((line) =>
            line ? (
              <div key={line.id}>
                <dt className="text-caption font-semibold">{line.label}</dt>
                <dd className="text-caption text-muted-foreground">{line.detail}</dd>
              </div>
            ) : null,
          )}
        </dl>
        <p className="text-caption text-muted-foreground">
          {checkedAt ? `Places last checked ${checkedWhen(checkedAt, now)}.` : 'Places not checked yet.'}
        </p>
        {checking ? <Progress label={`Checking ${countLabel(places.total, 'place')}`} hideLabel /> : null}
        {hydration?.status === 'error' ? (
          <Callout tone="warning" live title="The places could not be checked">
            {hydration.error?.message}
          </Callout>
        ) : null}
        {readOnly ? (
          <p className="text-caption text-muted-foreground">Save a copy of this trip to check it again.</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              loading={checking}
              disabled={!online || places.total === 0}
              leadingIcon={<RefreshCw aria-hidden="true" />}
              ref={recheck}
              onClick={() => void recheckTrip(tripId)}
            >
              Re-check now
            </Button>
            {checking ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  recheck.current?.focus();
                  cancelHydration(tripId);
                }}
              >
                Stop checking
              </Button>
            ) : null}
            {online ? null : <span className="text-caption text-muted-foreground">You are offline.</span>}
          </div>
        )}
      </div>
      {result && !checking ? <Changes result={result} /> : null}
    </section>
  );
}
