/** Re-plan one day or the whole trip from an instruction, or plan what has nothing on it yet. */

import { useEffect, useState } from 'react';
import { dismissUndoToast } from '../../components/trip/undo.ts';
import { Dialog, LoadingBlock, onDemand } from '../../components/ui/index.ts';
import { useRefinement } from '../../lib/stores/generation.ts';
import { useTrip } from '../../lib/stores/trips.ts';
import { isUnplanned, useOutcomeStore, watch } from './refine/run.ts';
import { Unavailable } from './shared/Unavailable.tsx';

const Refine = onDemand(() => import('./refine/Refine.tsx').then((m) => m.default), {
  Loading: () => <LoadingBlock label="Opening" />,
  Unavailable,
});

export interface RefineDialogProps {
  tripId: string;
  dayNumber?: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Wording to start with, e.g. from a warning. */
  initialInstruction?: string | undefined;
}

export function RefineDialog({ open, ...props }: RefineDialogProps) {
  return open ? <OpenRefineDialog {...props} /> : null;
}

function OpenRefineDialog({
  tripId,
  dayNumber,
  onOpenChange,
  initialInstruction,
}: Omit<RefineDialogProps, 'open'>) {
  const trip = useTrip(tripId);
  const run = useRefinement(tripId);
  const outcome = useOutcomeStore((s) => s[tripId]);
  const [picked, setPicked] = useState(() => (run?.status === 'failed' ? run.request.dayNumber : dayNumber));
  // A run that is going on, or has just ended, says what it was about.
  const scope = run?.status === 'running' || run?.status === 'succeeded' ? run.request.dayNumber : picked;
  // An empty day that has just been planned is not empty any more: the plan it replaced says so.
  const replaced =
    run?.status === 'succeeded' && outcome?.startedAt === run.startedAt ? outcome.before : null;
  const plan = replaced ?? trip;
  const unplanned = plan !== undefined && isUnplanned(plan, scope);
  const what = scope === undefined ? 'the trip' : `day ${scope}`;

  // Here rather than in the lazy inside: the dialog can be closed before that has arrived.
  useEffect(() => watch(tripId), [tripId]);
  // On a phone the last change's confirmation would lie over the form, and it ends with the re-plan.
  useEffect(() => dismissUndoToast(tripId), [tripId]);
  const close = () => onOpenChange(false);

  return (
    <Dialog
      open
      onOpenChange={close}
      title={`${unplanned ? 'Plan' : 'Re-plan'} ${what}`}
      description={`${unplanned ? '' : 'Locked stops stay as they are. '}The result is one step you can undo.`}
    >
      <Refine
        tripId={tripId}
        dayNumber={dayNumber}
        scope={scope}
        unplanned={unplanned}
        onScopeChange={setPicked}
        initialInstruction={initialInstruction}
        onClose={close}
      />
    </Dialog>
  );
}
