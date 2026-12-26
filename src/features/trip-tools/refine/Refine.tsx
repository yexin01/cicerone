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
import { whyLeftFree } from '../../../lib/trip/leftFree.ts';
import { destinationNow } from '../../../lib/trip/selectors.ts';
import { useClaimFocus } from '../shared/focus.ts';
import { Result } from './Result.tsx';
import { Running } from './Running.tsx';
import { startReplan, useOutcomeStore } from './run.ts';

const CHANGES = [
  { label: 'Slower pace', text: 'Slower pace, with fewer stops and more time at each.' },
  { label: 'More food', text: 'More food experiences.' },
  { label: 'Less walking', text: 'Less walking between stops.' },
  { label: 'Rainy-day version', text: 'Make a rainy-day version with indoor places.' },
  { label: 'Cheaper', text: 'Make it cheaper.' },
];

/** For a trip in which some days have nothing on them. */
const FILL = { label: 'Plan the empty days', text: 'Plan the days that have nothing on them.' };

/** For a day with nothing on it, where there is nothing yet to be slower or cheaper than. */
const IDEAS = [
  { label: 'Relaxed', text: 'Relaxed, with few stops.' },
  { label: 'Food and markets', text: 'Good food and a market.' },
  { label: 'Museums and sights', text: 'Museums and the main sights.' },
  { label: 'Outdoors', text: 'Mostly outdoors, with parks and views.' },
  { label: 'Indoors', text: 'Indoor places, in case it rains.' },
  { label: 'Low cost', text: 'Free or cheap places.' },
];

/** What the server takes, less the words that `asked` puts in front. */
const MAX = 1980;

/** Said in full, so that a wish for an empty day is not taken for a small change to it. */
const asked = (wish: string, scope: number | undefined) =>
  `Plan this ${scope === undefined ? 'trip' : 'day'}. ${wish}`.trim();
const wishIn = (instruction: string) => instruction.replace(/^Plan this (?:day|trip)\. ?/, '');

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
  unplanned,
  onScopeChange,
  initialInstruction,
  onClose,
}: {
  tripId: string;
  /** The day the dialog was opened for, if any. */
  dayNumber: number | undefined;
  scope: number | undefined;
  /** There is nothing in the scope yet. */
  unplanned: boolean;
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
  // One that did not finish, with its wording. What was asked for another day is no help here.
  const unfinished = run && run.status !== 'succeeded' && run.request.dayNumber === scope ? run : undefined;
  const [instruction, setInstruction] = useState(
    // Wording handed in (from a warning) comes first.
    () => initialInstruction ?? wishIn(unfinished?.request.instruction ?? ''),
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
    return (
      <Running
        run={run}
        unplanned={unplanned}
        onCancel={() => useGenerationStore.getState().cancel(tripId)}
      />
    );
  }
  if (run?.status === 'succeeded') {
    if (outcome?.startedAt !== run.startedAt) return <LoadingBlock label="Finishing" />;
    return (
      <Result
        run={run}
        unplanned={unplanned}
        outcome={outcome}
        trip={trip}
        onDone={onClose}
        onUndo={() => {
          if (!undoIfLatest(tripId, outcome.revision)) return;
          setInstruction(wishIn(run.request.instruction));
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
      <Callout tone="info" title={`${unplanned ? 'Planning' : 'Re-planning'} is not available`}>
        This server has no language model set up. You can still add, move and remove stops yourself.
      </Callout>
    );
  }

  const offline = !online || status === 'offline';
  const locked = trip.days
    .filter((d) => scope === undefined || d.dayNumber === scope)
    .flatMap((d) => d.activities)
    .filter((a) => a.isLocked);
  // On the way, what is over stays as it was.
  const now = destinationNow(trip);
  const ahead = trip.days.filter((d) => d.date >= now.date);
  const gaps =
    scope === undefined && ahead.some((d) => d.activities.length === 0 && whyLeftFree(trip, d, now) === null);
  const suggestions = unplanned ? IDEAS : gaps ? [FILL, ...CHANGES] : CHANGES;
  const text = instruction.trim();
  // An empty day can be planned without a wish.
  const ready = (text !== '' || unplanned) && !offline;

  const start = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setUndone(false);
    startReplan(tripId, {
      instruction: unplanned ? asked(text, scope) : text,
      ...(scope === undefined ? {} : { dayNumber: scope }),
    });
  };

  return (
    <form ref={form} onSubmit={start} className="flex flex-col gap-4 text-sm">
      <ClaimFocus target={field} />
      {unfinished?.status === 'failed' ? (
        <Callout tone="danger" live title={`${unplanned ? 'Planning' : 'Re-planning'} did not work`}>
          {unfinished.error?.message} Your plan is as it was.
        </Callout>
      ) : null}
      {unfinished?.status === 'cancelled' ? (
        <p role="status" className="text-muted-foreground">
          Stopped. Your plan is as it was.
        </p>
      ) : null}
      {undone ? (
        <p role="status" className="text-muted-foreground">
          Undone. Your plan is as it was before.
        </p>
      ) : null}
      {dayNumber !== undefined && trip.days.length > 1 && !unplanned ? (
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
        <Field label="What to plan">
          <Select
            value={scope === undefined ? '0' : String(scope)}
            onValueChange={(value) => onScopeChange(value === '0' ? undefined : Number(value))}
            options={[
              { value: '0', label: 'Whole trip' },
              ...(ahead.length > 0 ? ahead : trip.days).map((d) => ({
                value: String(d.dayNumber),
                label: `Day ${d.dayNumber}${d.title ? `: ${d.title}` : ''}`,
              })),
            ]}
          />
        </Field>
      ) : null}
      <div role="group" aria-label={unplanned ? 'Ideas' : 'Quick changes'} className="flex flex-wrap gap-2">
        {suggestions.map((preset) => (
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
      <Field label={unplanned ? 'What would you like to do?' : 'What should change?'} optional={unplanned}>
        <Textarea
          ref={field}
          value={instruction}
          maxLength={MAX}
          rows={3}
          data-autofocus=""
          placeholder={
            unplanned
              ? 'For example: the old town in the morning, a swim after lunch'
              : 'For example: start later and end with a good dinner'
          }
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
          You are offline. Planning needs a connection.
        </p>
      ) : null}
      <Button
        type="submit"
        className="self-end"
        disabled={!ready}
        aria-describedby={offline ? hintId : undefined}
      >
        {unplanned ? `Plan the ${scope === undefined ? 'trip' : 'day'}` : 'Re-plan'}
      </Button>
    </form>
  );
}
