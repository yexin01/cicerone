// Walking-skeleton version: the trip-tools workstream (U1b) replaces this file and keeps the props.
import {
  Button,
  Callout,
  Dialog,
  EmptyState,
  ErrorState,
  LoadingBlock,
  toast,
} from '../../components/ui/index.ts';
import { useAlternatives } from '../../lib/api/queries.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useTrip, useTripsStore } from '../../lib/stores/trips.ts';
import { findStop } from '../../lib/trip/selectors.ts';
import { editTrip } from '../../lib/trip/signals.ts';
import type { ProposedChange } from '../../../shared/ops.ts';

export interface AlternativesDialogProps {
  tripId: string;
  activityId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function AlternativesDialog({ tripId, activityId, open, onOpenChange }: AlternativesDialogProps) {
  const trip = useTrip(tripId);
  const title = trip ? findStop(trip, activityId)?.activity.title : undefined;
  return (
    <Dialog
      open={open && title !== undefined}
      onOpenChange={onOpenChange}
      title={`Alternatives for ${title ?? 'this stop'}`}
      description="Swapping is one step you can undo."
    >
      <Alternatives tripId={tripId} activityId={activityId} onDone={() => onOpenChange(false)} />
    </Dialog>
  );
}

function Alternatives({
  tripId,
  activityId,
  onDone,
}: {
  tripId: string;
  activityId: string;
  onDone: () => void;
}) {
  const { status, canPlan } = useCapabilities();
  const query = useAlternatives(canPlan ? { tripId, activityId } : null);

  const swap = (change: ProposedChange) => {
    const result = editTrip(tripId, change.ops, { label: change.summary });
    if (!result?.applied) {
      toast.error('Could not swap this stop');
      return;
    }
    const label = useTripsStore.getState().lastUndoLabel(tripId);
    onDone();
    toast.success('Stop swapped', {
      action: {
        label: 'Undo',
        onClick: () => {
          const trips = useTripsStore.getState();
          if (trips.lastUndoLabel(tripId) === label) trips.undo(tripId);
        },
      },
    });
  };

  if (status === 'offline') {
    return <Callout tone="info">The server cannot be reached. Suggestions need it.</Callout>;
  }
  if (status === 'ready' && !canPlan) {
    return <Callout tone="info">Suggestions need the planning service, which is not set up.</Callout>;
  }
  if (query.isPending) return <LoadingBlock label="Looking for alternatives" />;
  if (query.isError) {
    return <ErrorState compact message={query.error.message} onRetry={() => void query.refetch()} />;
  }
  if (query.data.length === 0) {
    return <EmptyState compact title="No alternatives found" description="Try again later." />;
  }
  return (
    <ul className="flex flex-col gap-3">
      {query.data.map((change) => (
        <li key={change.id} className="flex flex-col gap-2 rounded-lg border border-border p-3 text-sm">
          <p className="font-semibold">{change.summary}</p>
          {change.rationale ? <p className="text-muted-foreground">{change.rationale}</p> : null}
          <Button
            size="sm"
            className="self-start"
            aria-label={`Use this: ${change.summary}`}
            onClick={() => swap(change)}
          >
            Use this
          </Button>
        </li>
      ))}
    </ul>
  );
}
