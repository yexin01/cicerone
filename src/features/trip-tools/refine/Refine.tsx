/** The inside of the re-plan dialog: ask, watch it work, see what changed. */

import { Lock } from 'lucide-react';
import { useId, useRef, useState, type FormEvent, type RefObject } from 'react';
import { undoIfLatest } from '../../../components/trip/undo.ts';
import {
  Button,
  Callout,
  Field,
  LoadingBlock,
  SegmentedControl,
  Select,
  Textarea,
  ToggleChip,
} from '../../../components/ui/index.ts';
import { useCapabilities } from '../../../lib/config.ts';
import { useOnlineStatus } from '../../../lib/hooks/useOnlineStatus.ts';
import { useGenerationStore, useRefinement } from '../../../lib/stores/generation.ts';
import { useTrip, useTripMeta } from '../../../lib/stores/trips.ts';
import { countLabel } from '../../../lib/trip/labels.ts';
import { useClaimFocus } from '../shared/focus.ts';
import { Result } from './Result.tsx';
import { Running } from './Running.tsx';
import { startReplan, useOutcomeStore } from './run.ts';

const PRESETS = [
  { label: 'Slower pace', text: 'Slower pace, with fewer stops and more time at each.' },
  { label: 'More food', text: 'More food experiences.' },
  { label: 'Less walking', text: 'Less walking between stops.' },
  { label: 'Rainy-day version', text: 'Make a rainy-day version with indoor places.' },
  { label: 'Cheaper', text: 'Make it cheaper.' },
];

const MAX = 2000;

const without = (instruction: string, sentence: string) =>
  instruction.replace(sentence, '').replace(/ {2,}/g, ' ').trim();

function ClaimFocus({ target }: { target: RefObject<HTMLElement | null> }) {
  useClaimFocus(target);
  return null;
}

export default function Refine({
  tripId,
  dayNumber,
  scope,
  onScopeChange,
  initialInstruction,
  onClose,
}: {
  tripId: string;
  /** The day the dialog was opened for, if any. */
  dayNumber: number | undefined;
  scope: number | undefined;
  onScopeChange: (scope: number | undefined) => void;
  initialInstruction: string | undefined;
  onClose: () => void;
}) {
  const trip = useTrip(tripId);
  const readOnly = useTripMeta(tripId)?.ephemeral === true;
  const run = useRefinement(tripId);
  const outcome = useOutcomeStore((s) => s[tripId]);
  const { status, canPlan } = useCapabilities();
  const online = useOnlineStatus();
  const [instruction, setInstruction] = useState(
    // Wording handed in (from a warning) comes before that of a run that did not finish.
    () => initialInstruction ?? (run && run.status !== 'succeeded' ? run.request.instruction : ''),
  );
  const [undone, setUndone] = useState(false);
  const hintId = useId();
  const form = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  if (!trip) return null;
  if (readOnly) {
    return <Callout tone="info">This is a shared trip. Save a copy to your trips to change it.</Callout>;
  }
  if (run?.status === 'running') {
    return <Running run={run} onCancel={() => useGenerationStore.getState().cancel(tripId)} />;
  }
  if (run?.status === 'succeeded') {
    if (outcome?.startedAt !== run.startedAt) return <LoadingBlock label="Finishing" />;
    return (
      <Result
        run={run}
        outcome={outcome}
        trip={trip}
        onDone={onClose}
        onUndo={() => {
          if (!undoIfLatest(tripId, outcome.revision)) return;
          setInstruction(run.request.instruction);
          setUndone(true);
          onScopeChange(run.request.dayNumber);
          useGenerationStore.getState().dismiss(tripId);
        }}
      />
    );
  }
  // While the configuration is loading, nothing is known to be missing yet.
  if ((status === 'ready' && !canPlan) || run?.error?.code === 'llm_not_configured') {
    return (
      <Callout tone="info" title="Re-planning is not available">
        This server has no language model set up. You can still add, move and remove stops yourself.
      </Callout>
    );
  }

  const offline = !online || status === 'offline';
  const locked = trip.days
    .filter((d) => scope === undefined || d.dayNumber === scope)
    .flatMap((d) => d.activities)
    .filter((a) => a.isLocked);
  const text = instruction.trim();

  const start = (event: FormEvent) => {
    event.preventDefault();
    if (!text || offline) return;
    setUndone(false);
    startReplan(tripId, { instruction: text, ...(scope === undefined ? {} : { dayNumber: scope }) });
  };

  return (
    <form ref={form} onSubmit={start} className="flex flex-col gap-4 text-sm">
      <ClaimFocus target={field} />
      {run?.status === 'failed' ? (
        <Callout tone="danger" live title="Re-planning did not work">
          {run.error?.message} Your plan is as it was.
        </Callout>
      ) : null}
      {run?.status === 'cancelled' ? (
        <p role="status" className="text-muted-foreground">
          Stopped. Your plan is as it was.
        </p>
      ) : null}
      {undone ? (
        <p role="status" className="text-muted-foreground">
          Undone. Your plan is as it was before.
        </p>
      ) : null}
      {dayNumber !== undefined && trip.days.length > 1 ? (
        <SegmentedControl
          label="What to re-plan"
          value={scope === undefined ? 'trip' : 'day'}
          onValueChange={(value) => onScopeChange(value === 'trip' ? undefined : dayNumber)}
          options={[
            { value: 'day', label: `Day ${dayNumber}` },
            { value: 'trip', label: 'Whole trip' },
          ]}
          className="self-start"
        />
      ) : null}
      {dayNumber === undefined && trip.days.length > 1 ? (
        <Field label="What to re-plan">
          <Select
            value={scope === undefined ? '0' : String(scope)}
            onValueChange={(value) => onScopeChange(value === '0' ? undefined : Number(value))}
            options={[
              { value: '0', label: 'Whole trip' },
              ...trip.days.map((d) => ({
                value: String(d.dayNumber),
                label: `Day ${d.dayNumber}${d.title ? `: ${d.title}` : ''}`,
              })),
            ]}
          />
        </Field>
      ) : null}
      <div role="group" aria-label="Quick changes" className="flex flex-wrap gap-2">
        {PRESETS.map((preset) => (
          <ToggleChip
            key={preset.label}
            selected={instruction.includes(preset.text)}
            onSelectedChange={(selected) =>
              setInstruction((current) =>
                selected ? `${current.trim()} ${preset.text}`.trim() : without(current, preset.text),
              )
            }
          >
            {preset.label}
          </ToggleChip>
        ))}
      </div>
      <Field label="What should change?">
        <Textarea
          ref={field}
          value={instruction}
          maxLength={MAX}
          rows={3}
          data-autofocus=""
          placeholder="For example: start later and end with a good dinner"
          onChange={(event) => setInstruction(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) form.current?.requestSubmit();
          }}
        />
      </Field>
      {locked.length ? (
        <p className="flex items-start gap-2 text-muted-foreground">
          <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 break-words">
            {countLabel(locked.length, 'locked stop')} {locked.length === 1 ? 'stays' : 'stay'} as{' '}
            {locked.length === 1 ? 'it is' : 'they are'}: {locked.map((a) => a.title).join(', ')}.
          </span>
        </p>
      ) : null}
      {offline ? (
        <p id={hintId} className="text-warning">
          You are offline. Re-planning needs a connection.
        </p>
      ) : null}
      <Button
        type="submit"
        className="self-end"
        disabled={!text || offline}
        aria-describedby={offline ? hintId : undefined}
      >
        Re-plan
      </Button>
    </form>
  );
}
