/** Changes the assistant suggests, waiting for the traveler's word. */

import { Eye, EyeOff, Sparkles } from 'lucide-react';
import { Button, Callout } from '../../../components/ui/index.ts';
import type { OpFailure, TripProposal } from '../../../lib/stores/trips.ts';

export interface ProposalBarProps {
  /** Pending suggestions, oldest first. */
  pending: TripProposal[];
  /** The one being previewed, with what could not be applied and where the changes are. */
  preview: { id: string; errors: OpFailure[]; days: number[] } | null;
  /** `null` = all days shown. */
  shownDay: number | null;
  onPreview: (proposalId: string | null) => void;
  onShowDay: (dayNumber: number) => void;
  onApply: (proposalId: string) => void;
  onDismiss: (proposalId: string) => void;
}

export function ProposalBar({
  pending,
  preview,
  shownDay,
  onPreview,
  onShowDay,
  onApply,
  onDismiss,
}: ProposalBarProps) {
  // The newest is the one just talked about; older ones follow once it is dealt with.
  const current = pending.find((p) => p.id === preview?.id) ?? pending.at(-1);
  if (!current) return null;
  const previewing = preview?.id === current.id;
  const elsewhere = previewing && shownDay !== null ? preview.days.filter((day) => day !== shownDay) : [];
  const others = pending.length - 1;

  return (
    <section aria-label="Suggested change">
      <Callout
        tone="info"
        icon={<Sparkles />}
        action={
          <>
            <Button
              size="sm"
              variant="outline"
              aria-pressed={previewing}
              leadingIcon={previewing ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
              onClick={() => onPreview(previewing ? null : current.id)}
            >
              {previewing ? 'Close preview' : 'Preview'}
            </Button>
            <Button size="sm" onClick={() => onApply(current.id)}>
              Apply <span className="sr-only">the suggestion</span>
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onDismiss(current.id)}>
              Dismiss <span className="sr-only">the suggestion</span>
            </Button>
          </>
        }
      >
        <p className="break-words">
          <span className="font-semibold">Cicerone suggests: </span>
          {current.change.summary}
        </p>
        {previewing ? (
          <p className="text-caption text-muted-foreground">
            This is how the plan would look. Nothing changes until you apply it.
          </p>
        ) : null}
        {previewing && preview.errors.length > 0 ? (
          <ul className="list-disc pl-4 text-caption">
            {preview.errors.map((error) => (
              <li key={error.index}>Cannot be done: {error.message}</li>
            ))}
          </ul>
        ) : null}
        {elsewhere.length > 0 ? (
          <p className="flex flex-wrap items-center gap-x-2 text-caption">
            It also changes
            {elsewhere.map((day) => (
              <Button key={day} variant="link" size="sm" onClick={() => onShowDay(day)}>
                day {day}
              </Button>
            ))}
          </p>
        ) : null}
        {others > 0 ? (
          <p className="text-caption text-muted-foreground">
            {others} more {others === 1 ? 'suggestion' : 'suggestions'} waiting.
          </p>
        ) : null}
      </Callout>
    </section>
  );
}
