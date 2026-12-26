import { ArrowRightLeft, Check, Clock3, Minus, MoveVertical, Pencil, Plus, Sparkles } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatDate } from '../../../shared/engine/time.ts';
import { useTripWorkspace } from '../../app/trip/workspaceContext.ts';
import { cn } from '../../components/ui/cn.ts';
import { Badge, Button, Callout, Card, Collapsible } from '../../components/ui/index.ts';
import { useProposals, useTrip, useTripsStore, type TripProposal } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { acceptProposalWithSignals } from '../../lib/trip/signals.ts';
import {
  changeLines,
  previewChange,
  type ChangeKind,
  type ChangeLine,
  type ChangePreview,
  type PreviewDay,
  type RowMark,
} from './proposalView.ts';

const ICONS: Record<ChangeKind, typeof Plus> = {
  add: Plus,
  remove: Minus,
  move: MoveVertical,
  time: Clock3,
  replace: ArrowRightLeft,
  edit: Pencil,
};

const MARKS: Record<RowMark, { label: string; tone: 'success' | 'danger' | 'info' | 'warning' }> = {
  new: { label: 'New', tone: 'success' },
  removed: { label: 'Removed', tone: 'danger' },
  moved: { label: 'Moved', tone: 'info' },
  replaced: { label: 'Replaced', tone: 'info' },
  retimed: { label: 'New time', tone: 'warning' },
};

function Changes({ lines, verb }: { lines: ChangeLine[]; verb: 'will' | 'did' }) {
  return (
    <ul aria-label="Changes" className="flex flex-col gap-1.5">
      {lines.map((line) => {
        const Icon = ICONS[line.kind];
        return (
          <li key={line.index} className="flex items-start gap-2 text-sm">
            <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 break-words">
              <span className={cn(line.refusal && 'text-muted-foreground line-through')}>{line.text}</span>
              {line.refusal ? (
                <span className="block text-caption text-danger">
                  {verb === 'will' ? 'Will not be applied: ' : 'Not applied: '}
                  {line.refusal}
                </span>
              ) : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function summaryOfCounts(counts: ChangePreview['counts']): string {
  return [
    counts.added ? `${counts.added} added` : '',
    counts.removed ? `${counts.removed} removed` : '',
    counts.moved ? `${counts.moved} moved` : '',
    counts.retimed ? `${counts.retimed} at a new time` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

function Schedule({ days }: { days: PreviewDay[] }) {
  return (
    <div className="flex flex-col gap-3">
      {days.map((day) => (
        <div key={day.dayNumber} className="flex flex-col gap-1">
          <p className="text-caption font-semibold">
            Day {day.dayNumber} · {formatDate(day.date)}
          </p>
          <ol aria-label={`Day ${day.dayNumber} after the change`} className="flex flex-col gap-1">
            {day.rows.map((row) => (
              <li key={row.id} className="flex items-start gap-2 text-caption">
                <span className={cn('tabular w-11 shrink-0', row.mark === 'removed' && 'line-through')}>
                  {row.time}
                </span>
                <span className="min-w-0 flex-1 break-words">
                  <span className={cn(row.mark === 'removed' && 'text-muted-foreground line-through')}>
                    {row.title}
                  </span>
                  {row.was ? <span className="text-muted-foreground"> (was {row.was})</span> : null}
                </span>
                {row.mark ? <Badge tone={MARKS[row.mark].tone}>{MARKS[row.mark].label}</Badge> : null}
              </li>
            ))}
          </ol>
        </div>
      ))}
    </div>
  );
}

const STATUS: Record<TripProposal['status'], ReactNode> = {
  pending: <Badge tone="info">Not applied yet</Badge>,
  applied: (
    <Badge tone="success" icon={<Check aria-hidden="true" />}>
      Applied
    </Badge>
  ),
  rejected: <Badge tone="neutral">Dismissed</Badge>,
  failed: <Badge tone="danger">Could not apply</Badge>,
};

export interface ProposalCardProps {
  tripId: string;
  proposalId: string;
  /** `planSignature` of the plan the change was suggested for. */
  basis?: string | undefined;
}

/**
 * A change the agent suggests. Nothing happens until Apply; the traveler sees what would change
 * first, what would be refused and why, and can take it back afterwards.
 */
export function ProposalCard({ tripId, proposalId, basis }: ProposalCardProps) {
  const trip = useTrip(tripId);
  const proposal = useProposals(tripId).find((p) => p.id === proposalId);
  const step = useTripsStore((s) => s.history[tripId]?.past.find((e) => e.proposalId === proposalId));
  const isLastStep = useTripsStore((s) => s.history[tripId]?.past.at(-1)?.proposalId === proposalId);
  const workspace = useTripWorkspace();
  const card = useRef<HTMLDivElement>(null);
  const acted = useRef(false);
  const [said, setSaid] = useState('');
  const headingId = useId();

  const status = proposal?.status;
  const preview = useMemo(() => {
    if (!trip || proposal?.status !== 'pending') return null;
    const result = useTripsStore.getState().previewProposal(tripId, proposal.id);
    return result && previewChange(trip, proposal.change.ops, result, basis);
  }, [trip, proposal, tripId, basis]);

  // The button that was pressed is gone afterwards; the card keeps the keyboard.
  useEffect(() => {
    if (!acted.current) return;
    acted.current = false;
    card.current?.focus({ preventScroll: true });
  }, [status]);

  if (!proposal) {
    return (
      <p className="text-caption text-muted-foreground">
        A suggested change from this reply is no longer available.
      </p>
    );
  }
  const { summary, rationale, ops } = proposal.change;

  const act = (action: () => string) => () => {
    acted.current = true;
    setSaid(action());
  };

  const apply = act(() => {
    const result = acceptProposalWithSignals(tripId, proposal.id);
    if (!result || result.applied === 0) return 'The change could not be applied.';
    const refused = result.errors.length;
    return refused
      ? `Applied ${ops.length - refused} of ${ops.length} changes.`
      : 'Change applied to your plan.';
  });

  const showOnTimeline = () => {
    if (!preview) return;
    const ui = useUiStore.getState();
    const { activityId, dayNumber } = preview.target;
    if (dayNumber !== undefined) ui.selectDay(dayNumber);
    if (activityId) ui.focusOnMap(activityId);
    workspace?.showPlan();
  };

  // What was done is described against the plan it was done to; what was not, against today's.
  const described = step?.itinerary ?? (status === 'applied' ? undefined : trip);
  const lines = preview?.lines ?? changeLines(described, ops, proposal.errors, described ?? trip);
  const applicable = preview?.applicable ?? 0;
  const counts = preview ? summaryOfCounts(preview.counts) : '';

  return (
    <Card
      as="article"
      ref={card}
      tabIndex={-1}
      aria-label={`Suggested change: ${summary}`}
      className={cn('flex flex-col gap-3 p-3.5', status === 'pending' && 'border-primary/40 shadow-sm')}
    >
      <header className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="eyebrow flex items-center gap-1.5 text-primary">
            <Sparkles aria-hidden="true" className="size-3.5" />
            Suggested change
          </p>
          {STATUS[proposal.status]}
        </div>
        <h3 id={headingId} className="font-semibold text-balance break-words">
          {summary}
        </h3>
        {rationale && status === 'pending' ? (
          <p className="text-caption break-words text-muted-foreground">{rationale}</p>
        ) : null}
      </header>

      {preview?.stale ? (
        <p className="rounded-md bg-warning-subtle px-2.5 py-2 text-caption">
          Your plan changed since this was suggested. It was checked again: this is what would happen now.
        </p>
      ) : null}

      {status === 'rejected' ? null : <Changes lines={lines} verb={status === 'pending' ? 'will' : 'did'} />}

      {preview && preview.days.length > 0 ? (
        <div>
          {counts ? <p className="text-caption text-muted-foreground">{counts}</p> : null}
          <Collapsible title="See the new schedule" triggerClassName="text-caption text-primary">
            <Schedule days={preview.days} />
          </Collapsible>
        </div>
      ) : null}

      {preview && preview.warnings.length > 0 ? (
        <Callout tone="warning" title="After this change">
          <ul className="flex flex-col gap-1 text-caption">
            {preview.warnings.slice(0, 4).map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
            {preview.warnings.length > 4 ? <li>and {preview.warnings.length - 4} more</li> : null}
          </ul>
        </Callout>
      ) : null}

      {preview && applicable === 0 ? (
        <p className="text-caption font-semibold">None of this can be applied to your plan as it is now.</p>
      ) : preview?.unchanged ? (
        <p className="text-caption font-semibold">Your plan already has this change.</p>
      ) : null}

      {status === 'pending' ? (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={!preview || applicable === 0 || preview.unchanged}
            aria-label={
              applicable > 0 && applicable < ops.length
                ? `Apply ${applicable} of ${ops.length}: ${summary}`
                : `Apply: ${summary}`
            }
            onClick={apply}
          >
            {applicable > 0 && applicable < ops.length ? `Apply ${applicable} of ${ops.length}` : 'Apply'}
          </Button>
          {preview && preview.target.dayNumber !== undefined ? (
            <Button
              size="sm"
              variant="outline"
              aria-label={`Show on timeline: ${summary}`}
              onClick={showOnTimeline}
            >
              Show on timeline
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Dismiss: ${summary}`}
            onClick={act(() => {
              useTripsStore.getState().rejectProposal(tripId, proposal.id);
              return 'Suggestion dismissed.';
            })}
          >
            Dismiss
          </Button>
        </div>
      ) : null}

      {status === 'applied' && step ? (
        <div className="flex flex-wrap items-center gap-2">
          {isLastStep ? (
            <Button
              size="sm"
              variant="outline"
              aria-label={`Undo: ${summary}`}
              onClick={(event) => {
                // Undo appears where Apply was, so the second click of a double click lands on it.
                if (event.detail > 1) return;
                act(() => {
                  useTripsStore.getState().undo(tripId);
                  return 'Change undone.';
                })();
              }}
            >
              Undo
            </Button>
          ) : (
            <p className="text-caption text-muted-foreground">
              You have edited the plan since. Undo in the plan steps back through those edits first.
            </p>
          )}
        </div>
      ) : null}

      <p role="status" className="sr-only">
        {said}
      </p>
    </Card>
  );
}
