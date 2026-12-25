import { useState } from 'react';
import { Badge, Button, Card, toast } from '../../components/ui/index.ts';
import { useProposals, useTripHistory, useTripsStore } from '../../lib/stores/trips.ts';
import { acceptProposalWithSignals } from '../../lib/trip/signals.ts';

export function ProposalCard({ tripId, id, lines }: { tripId: string; id: string; lines: string[] }) {
  const proposal = useProposals(tripId).find((p) => p.id === id);
  const { undoLabel } = useTripHistory(tripId);
  const [applied, setApplied] = useState<string | null>(null);
  if (!proposal) return null;
  const { summary, rationale } = proposal.change;

  const apply = () => {
    const result = acceptProposalWithSignals(tripId, id);
    if (!result?.applied) {
      toast.error('This change could not be applied', { description: result?.errors[0]?.message });
      return;
    }
    setApplied(useTripsStore.getState().lastUndoLabel(tripId));
  };

  return (
    <Card as="article" aria-label={`Suggested change: ${summary}`} className="flex flex-col gap-2 p-3">
      <p className="font-semibold">{summary}</p>
      {rationale ? <p className="text-caption text-muted-foreground">{rationale}</p> : null}
      <ul aria-label="Changes" className="flex list-disc flex-col gap-0.5 pl-5 text-caption">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {proposal.errors.length > 0 ? (
        <ul aria-label="Not applied" className="text-caption font-medium text-danger">
          {proposal.errors.map((error) => (
            <li key={error.index}>{error.message}</li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center gap-2" role="status">
        {proposal.status === 'pending' ? (
          <>
            <Button size="sm" aria-label={`Apply: ${summary}`} onClick={apply}>
              Apply
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Dismiss: ${summary}`}
              onClick={() => useTripsStore.getState().rejectProposal(tripId, id)}
            >
              Dismiss
            </Button>
          </>
        ) : null}
        {proposal.status === 'applied' ? (
          <>
            <Badge tone="success">Applied</Badge>
            {applied !== null && applied === undoLabel ? (
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Undo: ${summary}`}
                onClick={() => useTripsStore.getState().undo(tripId)}
              >
                Undo
              </Button>
            ) : null}
          </>
        ) : null}
        {proposal.status === 'rejected' ? <Badge>Dismissed</Badge> : null}
        {proposal.status === 'failed' ? <Badge tone="danger">Could not apply</Badge> : null}
      </div>
    </Card>
  );
}
