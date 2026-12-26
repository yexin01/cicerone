/** Re-plan one day or the whole trip from an instruction. */

import { useEffect, useState } from 'react';
import { Dialog, LoadingBlock, onDemand } from '../../components/ui/index.ts';
import { useRefinement } from '../../lib/stores/generation.ts';
import { watch } from './refine/run.ts';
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
  const run = useRefinement(tripId);
  const [picked, setPicked] = useState(() => (run?.status === 'failed' ? run.request.dayNumber : dayNumber));
  // A run that is going on, or has just ended, says what it was about.
  const scope = run?.status === 'running' || run?.status === 'succeeded' ? run.request.dayNumber : picked;

  // Here rather than in the lazy inside: the dialog can be closed before that has arrived.
  useEffect(() => watch(tripId), [tripId]);
  const close = () => onOpenChange(false);

  return (
    <Dialog
      open
      onOpenChange={close}
      title={scope === undefined ? 'Re-plan the trip' : `Re-plan day ${scope}`}
      description="Locked stops stay as they are. The result is one step you can undo."
    >
      <Refine
        tripId={tripId}
        dayNumber={dayNumber}
        scope={scope}
        onScopeChange={setPicked}
        initialInstruction={initialInstruction}
        onClose={close}
      />
    </Dialog>
  );
}
