// Walking-skeleton version: the trip-tools workstream (U1b) replaces this file and keeps the props.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Button,
  Callout,
  Dialog,
  Field,
  Progress,
  Textarea,
  ToggleChip,
  toast,
} from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useGenerationStore, useRefinement } from '../../lib/stores/generation.ts';

export interface RefineDialogProps {
  tripId: string;
  dayNumber?: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const PRESETS = ['Slower pace', 'More food', 'Less walking', 'Rainy-day version', 'Cheaper'];

export function RefineDialog({ tripId, dayNumber, open, onOpenChange }: RefineDialogProps) {
  const title = dayNumber === undefined ? 'Re-plan the trip' : `Re-plan day ${dayNumber}`;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description="Locked stops stay as they are. The result is one step you can undo."
    >
      <Refine tripId={tripId} dayNumber={dayNumber} onDone={() => onOpenChange(false)} />
    </Dialog>
  );
}

function Refine({
  tripId,
  dayNumber,
  onDone,
}: {
  tripId: string;
  dayNumber: number | undefined;
  onDone: () => void;
}) {
  const run = useRefinement(tripId);
  const { status, canPlan } = useCapabilities();
  const [instruction, setInstruction] = useState('');
  const onScreen = useRef(false);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  const start = (event: FormEvent) => {
    event.preventDefault();
    const text = instruction.trim();
    if (!text) return;
    // Errors are shown from the run's state.
    useGenerationStore
      .getState()
      .startRefine(tripId, { instruction: text, ...(dayNumber === undefined ? {} : { dayNumber }) })
      .then(() => {
        // The dialog says so itself; the toast is for someone who has closed it.
        if (!onScreen.current) toast.success('Plan updated', { id: `refined-${tripId}` });
      })
      .catch(() => {});
  };
  const close = () => {
    useGenerationStore.getState().dismiss(tripId);
    onDone();
  };

  if (run?.status === 'running') {
    return (
      <div className="flex flex-col gap-3">
        <Progress label="Re-planning" value={Math.round(run.progress * 100)} showValue />
        <p role="status" className="text-sm text-muted-foreground">
          {run.messages.at(-1) ?? 'Starting'}
        </p>
        <Button
          variant="outline"
          className="self-start"
          onClick={() => useGenerationStore.getState().cancel(tripId)}
        >
          Cancel
        </Button>
      </div>
    );
  }
  if (run?.status === 'succeeded') {
    return (
      <div className="flex flex-col gap-3 text-sm">
        <Callout tone="success" live title="Plan updated">
          {run.changeSummary ?? 'The new plan is in your itinerary.'}
          {run.replacedEdits ? ' Edits made while it was planning were replaced: undo to get them back.' : ''}
        </Callout>
        <Button className="self-start" onClick={close}>
          Done
        </Button>
      </div>
    );
  }
  // While the configuration is loading, nothing is known to be missing yet.
  if (status === 'ready' && !canPlan) {
    return <Callout tone="info">Re-planning needs the planning service, which is not set up.</Callout>;
  }
  return (
    <form onSubmit={start} className="flex flex-col gap-3">
      {run?.status === 'failed' ? (
        <Callout tone="danger" live>
          {run.error?.message}
        </Callout>
      ) : null}
      <div role="group" aria-label="Quick changes" className="flex flex-wrap gap-2">
        {PRESETS.map((preset) => (
          <ToggleChip
            key={preset}
            selected={instruction === preset}
            onSelectedChange={(selected) => setInstruction(selected ? preset : '')}
          >
            {preset}
          </ToggleChip>
        ))}
      </div>
      <Field label="What should change?">
        <Textarea
          value={instruction}
          maxLength={2000}
          rows={3}
          onChange={(event) => setInstruction(event.target.value)}
        />
      </Field>
      <Button type="submit" className="self-start" disabled={!instruction.trim()}>
        Re-plan
      </Button>
    </form>
  );
}
