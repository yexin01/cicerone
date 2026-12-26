/** What a re-plan changed, with the way back. */

import { useRef } from 'react';
import { Button, Callout } from '../../../components/ui/index.ts';
import type { PlanRun, RefineInput } from '../../../lib/stores/generation.ts';
import { countLabel } from '../../../lib/trip/labels.ts';
import { diffItineraries } from '../../../../shared/engine/ops.ts';
import type { Itinerary } from '../../../../shared/schemas.ts';
import { useClaimFocus } from '../shared/focus.ts';
import type { Outcome } from './run.ts';

const SHOWN = 6;

const stopsOf = (trip: Itinerary) => trip.days.flatMap((d) => d.activities);

/** Locked stops that are gone or at another time. The planner keeps them; this checks. */
function brokenLocks(before: Itinerary, after: Itinerary): string[] {
  const now = new Map(stopsOf(after).map((a) => [a.id, a]));
  return stopsOf(before).flatMap((a) => {
    if (!a.isLocked) return [];
    const kept = now.get(a.id);
    return kept && kept.time === a.time ? [] : [a.title];
  });
}

function Changes({ before, after }: { before: Itinerary; after: Itinerary }) {
  const diff = diffItineraries(before, after);
  const groups: Array<[string, string[]]> = [
    ['Added', diff.added],
    ['Removed', diff.removed],
    ['Swapped or renamed', diff.replaced],
    ['Moved', diff.moved],
    ['New time or length', diff.retimed],
  ];
  const shown = groups.filter(([, ids]) => ids.length > 0);
  if (shown.length === 0) return null;
  return (
    <dl aria-label="What changed" className="flex flex-col gap-2">
      {shown.map(([name, ids]) => (
        <div key={name}>
          <dt className="text-caption font-semibold text-muted-foreground">
            {name} · {countLabel(ids.length, 'stop')}
          </dt>
          <dd className="break-words">
            {ids
              .slice(0, SHOWN)
              .map((id) => diff.titles[id])
              .join(', ')}
            {ids.length > SHOWN ? ` and ${ids.length - SHOWN} more` : ''}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function Result({
  run,
  unplanned,
  outcome,
  trip,
  onUndo,
  onDone,
}: {
  run: PlanRun<RefineInput>;
  unplanned: boolean;
  outcome: Outcome;
  trip: Itinerary;
  onUndo: () => void;
  onDone: () => void;
}) {
  const { before } = outcome;
  const done = useRef<HTMLButtonElement>(null);
  useClaimFocus(done);
  const broken = before ? brokenLocks(before, trip) : [];
  return (
    <div className="flex flex-col gap-4 text-sm">
      {before ? (
        <Callout tone="success" live title="Plan updated">
          {run.changeSummary ?? 'The new plan is in your itinerary.'}
          {run.replacedEdits ? ' Edits made while it was planning were replaced: undo to get them back.' : ''}
        </Callout>
      ) : (
        <Callout tone="info" live title={unplanned ? 'Nothing was planned' : 'Nothing was changed'}>
          {run.changeSummary ?? 'Your plan is as it was.'}
        </Callout>
      )}
      {broken.length ? (
        <Callout tone="danger" live title="A locked stop was changed">
          {broken.join(', ')}. Undo brings back the plan as it was.
        </Callout>
      ) : null}
      {before ? <Changes before={before} after={trip} /> : null}
      <div className="flex flex-wrap justify-end gap-2">
        {before ? (
          <Button variant="outline" onClick={onUndo}>
            Undo
          </Button>
        ) : null}
        <Button ref={done} data-autofocus="" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}
