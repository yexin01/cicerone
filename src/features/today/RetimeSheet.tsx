/**
 * "I'm running late" and "Start from now": the new times are worked out on the spot, without a
 * model, shown before anything changes and undone in one step.
 */

import { MessageSquare } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Callout,
  Dialog,
  Field,
  RadioGroup,
  SegmentedControl,
  Select,
  Spinner,
  Stepper,
  ToggleChip,
} from '../../components/ui/index.ts';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';
import type { Itinerary, TravelPreferences } from '../../../shared/schemas.ts';
import { applyChange, type Change } from './actions.ts';
import { followingDay, type DayStop } from './dayModel.ts';
import { clockText, shiftText } from './format.ts';
import { planReplan, type Choice, type ReplanIssue, type ReplanRow } from './replan.ts';
import { MINUTES_PER_DAY } from '../../../shared/engine/time.ts';
import { useOpeningHours } from './useOpeningHours.ts';

const QUICK = [15, 30, 45, 60];

export interface RetimeStart {
  kind: 'late' | 'now';
  delayMinutes: number;
}

/** Where re-timing begins unless the traveler says otherwise. */
function defaultStart(
  stops: readonly DayStop[],
  kind: RetimeStart['kind'],
  nowMin: number,
): string | undefined {
  const left = stops.filter((s) => s.status !== 'done');
  // Past midnight, what was planned for before it can no longer be given a new time.
  const late = left.filter((s) => nowMin < MINUTES_PER_DAY || s.start >= MINUTES_PER_DAY);
  const open = late.length > 0 ? late : left;
  const current = open.filter((s) => s.status === 'current').at(-1);
  const next = open.find((s) => s.status === 'upcoming');
  const first = kind === 'late' ? (next ?? current) : (current ?? next);
  return (first ?? open[0])?.activity.id;
}

function choiceLabel(choice: Choice, issue: ReplanIssue, lastDay: boolean): string {
  switch (choice) {
    case 'after':
      return 'Do it after the booked stop';
    case 'tomorrow':
      return lastDay ? 'Move to another day' : 'Move to the next day';
    case 'skip':
      return 'Take it off the plan';
    case 'shorten':
      return `Shorten it to ${issue.shortenTo ?? ''} minutes`;
    case 'keep':
      return 'Keep it anyway';
  }
}

function rowNote(row: ReplanRow) {
  if (row.fate === 'held') {
    return (
      <Badge>
        {row.held === 'locked' ? 'Locked' : row.held === 'blocked' ? 'Blocked' : 'Booked'} · stays
      </Badge>
    );
  }
  if (row.fate === 'undecided') return <Badge tone="warning">Your choice, below</Badge>;
  if (row.fate === 'tomorrow') return <Badge tone="info">Next day</Badge>;
  if (row.fate === 'skipped') return <Badge tone="warning">Taken off</Badge>;
  if (row.shortened) return <Badge tone="info">Shortened to {row.minutes} min</Badge>;
  if (row.fate === 'same') return <Badge>Unchanged</Badge>;
  return null;
}

function Preview({ rows }: { rows: ReplanRow[] }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <h3 id={id} className="text-sm font-semibold">
        New times
      </h3>
      <ul
        aria-labelledby={id}
        className="flex flex-col divide-y divide-border rounded-lg border border-border"
      >
        {rows.map((row) => (
          <li key={row.activityId} className="flex items-start gap-3 px-3 py-2.5 text-sm">
            <span className="tabular w-24 shrink-0">
              {row.after === null || row.after === row.before ? (
                <span className={row.fate === 'skipped' ? 'line-through' : undefined}>{row.before}</span>
              ) : (
                <>
                  <span className="text-muted-foreground line-through">{row.before}</span>
                  <span className="sr-only"> becomes </span>
                  <span aria-hidden="true"> </span>
                  <span className="font-semibold">{row.after}</span>
                </>
              )}
            </span>
            <span className="flex min-w-0 flex-1 flex-col items-start gap-1">
              <span className="font-medium break-words">{row.title}</span>
              {rowNote(row)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function RetimeSheet({
  tripId,
  trip,
  dayNumber,
  date,
  nowMin: clockMin,
  stops,
  initial,
  done,
  booked,
  preferences,
  onClose,
  onApplied,
  onAskAssistant,
}: {
  tripId: string;
  trip: Itinerary;
  dayNumber: number;
  date: string;
  nowMin: number;
  stops: readonly DayStop[];
  initial: RetimeStart;
  done: ReadonlySet<string>;
  booked: ReadonlySet<string>;
  preferences: TravelPreferences;
  onClose: () => void;
  onApplied: (change: Change) => void;
  onAskAssistant: () => void;
}) {
  // Frozen while the sheet is open, so that the preview does not shift under the traveler's thumb.
  const [nowMin] = useState(clockMin);
  const [kind, setKind] = useState(initial.kind);
  const [delay, setDelay] = useState(initial.delayMinutes);
  const [picked, setPicked] = useState<string>();
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const online = useOnlineStatus();

  const open = stops.filter((s) => s.status !== 'done');
  const startId = open.some((s) => s.activity.id === picked) ? picked! : defaultStart(stops, kind, nowMin);
  const startStop = open.find((s) => s.activity.id === startId);
  const { hours, loading, unknown } = useOpeningHours(open, date);
  const next = followingDay(trip, dayNumber);
  const lastDay = !next;

  const plan = useMemo(
    () =>
      startId === undefined
        ? null
        : planReplan({
            itinerary: trip,
            dayNumber,
            nowMin,
            mode: kind === 'late' ? { kind, delayMinutes: delay } : { kind },
            startId,
            doneIds: done,
            bookedIds: booked,
            choices,
            hours,
            preferences,
          }),
    [trip, dayNumber, nowMin, kind, delay, startId, done, booked, choices, hours, preferences],
  );

  const apply = () => {
    if (!plan || plan.blocker || !plan.changed) return;
    const change = applyChange(
      tripId,
      plan.ops,
      'Re-time today',
      kind === 'late' ? `Re-timed for running ${delay} minutes late.` : 'Re-timed from now.',
    );
    if (change) onApplied(change);
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Change of plans"
      description={`Times are worked out from ${clockText(nowMin)}. Locked and booked stops stay where they are.`}
      footer={
        <>
          <p
            role="status"
            className="self-center text-sm font-semibold text-danger empty:sr-only max-sm:order-1 sm:mr-auto"
          >
            {plan?.blocker}
          </p>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={apply}
            aria-disabled={!plan?.changed || plan.blocker !== null || undefined}
            className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          >
            Apply new times
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <SegmentedControl
          label="What happened"
          fullWidth
          value={kind}
          onValueChange={(value) => {
            setKind(value);
            setChoices({});
          }}
          options={[
            { value: 'late', label: 'Running late' },
            { value: 'now', label: 'Start from now' },
          ]}
        />
        {kind === 'late' ? (
          <div className="flex flex-col gap-2">
            <div role="group" aria-label="How late" className="flex flex-wrap gap-2">
              {QUICK.map((minutes) => (
                <ToggleChip
                  key={minutes}
                  selected={delay === minutes}
                  onSelectedChange={() => setDelay(minutes)}
                >
                  {minutes} min
                </ToggleChip>
              ))}
            </div>
            <Stepper label="Minutes late" value={delay} onValueChange={setDelay} min={5} max={360} step={5} />
          </div>
        ) : null}

        {open.length === 0 ? (
          <Callout tone="info">Everything today is ticked off, so there is nothing to re-time.</Callout>
        ) : (
          <Field label="Start with" hint="The stops after it move as far as they need to.">
            <Select
              value={startId}
              onValueChange={(value) => {
                setPicked(value);
                setChoices({});
              }}
              options={open.map((s) => ({
                value: s.activity.id,
                label: `${s.activity.time} ${s.activity.title}`,
              }))}
            />
          </Field>
        )}

        {startStop?.fixed ? (
          <Callout tone="warning">
            “{startStop.activity.title}” is at {startStop.activity.time} and stays there. If you cannot make
            it, contact them.
          </Callout>
        ) : null}

        {plan && plan.rows.length > 0 ? <Preview rows={plan.rows} /> : null}
        {next && plan && plan.nextDayShifts.length > 0 ? (
          <p className="text-sm">{shiftText(next.date, plan.nextDayShifts)}</p>
        ) : null}

        {plan?.issues.map((issue) => (
          <div key={issue.activityId} className="flex flex-col gap-2 rounded-lg bg-warning-subtle p-3">
            <p className="text-sm">{issue.message}</p>
            <RadioGroup
              label={`What to do with ${issue.title}`}
              hideLabel
              value={issue.choice ?? undefined}
              onValueChange={(choice) => setChoices((now) => ({ ...now, [issue.activityId]: choice }))}
              options={issue.options.map((option) => ({
                value: option,
                label: choiceLabel(option, issue, lastDay),
              }))}
            />
          </div>
        ))}

        <div aria-live="polite" className="flex flex-col gap-2 text-sm">
          {plan && !plan.changed ? (
            <p>Nothing needs to move: the gaps in your plan already absorb this.</p>
          ) : null}
          {loading ? (
            <p className="flex items-center gap-2 text-muted-foreground">
              <Spinner size="sm" /> Checking opening hours
            </p>
          ) : !online ? (
            <p className="text-muted-foreground">You are offline, so opening hours are not checked.</p>
          ) : unknown.length > 0 ? (
            <p className="text-muted-foreground">Opening hours not known for: {unknown.join(', ')}.</p>
          ) : null}
        </div>

        <Button variant="outline" leadingIcon={<MessageSquare aria-hidden="true" />} onClick={onAskAssistant}>
          Ask Cicerone to rework the rest of today
        </Button>
      </div>
    </Dialog>
  );
}
