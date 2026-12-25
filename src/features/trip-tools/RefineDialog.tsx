/** Re-plan one day or the whole trip from an instruction. */

import { lazy, Suspense, useState } from 'react';
import { Dialog, LoadingBlock, toast } from '../../components/ui/index.ts';
import { useGenerationStore, useRefinement } from '../../lib/stores/generation.ts';
import { Unavailable } from './shared/Unavailable.tsx';

const Refine = lazy(() => import('./refine/Refine.tsx').catch(() => ({ default: Unavailable })));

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

  const close = () => {
    const { refinements, dismiss, cancel } = useGenerationStore.getState();
    if (refinements[tripId]?.status === 'running') {
      toast.info('Still re-planning', {
        id: `refining-${tripId}`,
        description: 'It carries on, and you will be told when it is ready.',
        action: { label: 'Stop', onClick: () => cancel(tripId) },
      });
    } else dismiss(tripId);
    onOpenChange(false);
  };

  return (
    <Dialog
      open
      onOpenChange={close}
      title={scope === undefined ? 'Re-plan the trip' : `Re-plan day ${scope}`}
      description="Locked stops stay as they are. The result is one step you can undo."
    >
      <Suspense fallback={<LoadingBlock label="Opening" />}>
        <Refine
          tripId={tripId}
          dayNumber={dayNumber}
          scope={scope}
          onScopeChange={setPicked}
          initialInstruction={initialInstruction}
          onClose={close}
        />
      </Suspense>
    </Dialog>
  );
}
