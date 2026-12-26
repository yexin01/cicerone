/** Today's stops in order: what is done, what is on and what is left, with quick ways to say so. */

import { Check, Circle, CircleDot, Lock, Ticket, Wallet, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Badge, Button, cn, Field, Input } from '../../components/ui/index.ts';
import { parseLocalizedNumber } from '../../../shared/currency.ts';
import { formatDuration, formatMoney } from '../../../shared/format.ts';
import type { DayStop, StopStatus } from './dayModel.ts';
import { clockText } from './format.ts';
import { DetailsButton } from './StopExtras.tsx';

const FIXED_TEXT = {
  locked: 'Locked',
  blocked: 'Blocked time',
  booked: 'Booked',
  transport: 'Travel',
  logistics: 'Arrival and stay',
} as const;

/** Why the stop keeps its time, or what is still to do for it. */
function FixedBadge({ stop: { fixed, status } }: { stop: DayStop }) {
  if (!fixed) return null;
  if (fixed !== 'to-book') return <Badge icon={<Lock aria-hidden="true" />}>{FIXED_TEXT[fixed]}</Badge>;
  return status === 'done' || status === 'earlier' ? null : (
    <Badge tone="warning" icon={<Ticket aria-hidden="true" />}>
      Booking needed
    </Badge>
  );
}

const STATUS_TEXT: Record<StopStatus, string> = {
  done: 'Done',
  current: 'On now',
  earlier: 'Earlier, not ticked off',
  upcoming: 'Coming up',
};

function Marker({ status }: { status: StopStatus }) {
  const Icon = status === 'done' ? Check : status === 'current' ? CircleDot : Circle;
  return (
    <span
      className={cn(
        'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full',
        status === 'done' && 'bg-success-subtle text-success',
        status === 'current' && 'bg-primary text-primary-foreground',
        (status === 'earlier' || status === 'upcoming') && 'text-muted-foreground',
      )}
    >
      <Icon aria-hidden="true" className="size-4" />
      <span className="sr-only">{STATUS_TEXT[status]}.</span>
    </span>
  );
}

function CostForm({
  stop,
  currency,
  onSave,
  onClose,
}: {
  stop: DayStop;
  currency: string;
  /** `null` removes what was noted before. */
  onSave: (amount: number | null) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(stop.activity.actualCost?.toString() ?? '');
  const [error, setError] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const amount = parseLocalizedNumber(text);
    if (amount === null && (text.trim() !== '' || stop.activity.actualCost === undefined)) {
      setError('Enter an amount, such as 12.50.');
      return;
    }
    onSave(amount);
    onClose();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2 rounded-lg bg-muted p-3" noValidate>
      <Field
        label={`Spent at ${stop.activity.title}`}
        hint={`In ${currency}, for everyone together.${
          stop.activity.actualCost === undefined ? '' : ' Empty it to remove the amount.'
        }`}
        error={error}
      >
        <Input
          inputMode="decimal"
          autoComplete="off"
          autoFocus
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setError('');
          }}
        />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" size="sm">
          Save
        </Button>
        <Button variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export interface TimelineActions {
  onDone: (stop: DayStop, done: boolean) => void;
  onSkip: (stop: DayStop) => void;
  onCost: (stop: DayStop, amount: number | null) => void;
}

function Row({
  stop,
  date,
  currency,
  readOnly,
  onDone,
  onSkip,
  onCost,
}: TimelineActions & { stop: DayStop; date: string; currency: string; readOnly: boolean }) {
  const [costing, setCosting] = useState(false);
  const { activity, status } = stop;
  const done = status === 'done';
  const spent = activity.actualCost;

  return (
    <li
      aria-current={status === 'current' ? 'step' : undefined}
      className={cn(
        'flex gap-3 border-b border-border py-3 last:border-b-0',
        status === 'current' && '-mx-3 rounded-lg border-b-0 bg-primary-subtle px-3',
      )}
    >
      <Marker status={status} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="flex min-w-0 items-baseline gap-2">
            <span className="tabular shrink-0 text-sm font-semibold">{clockText(stop.start)}</span>
            <span className={cn('min-w-0 font-semibold break-words', done && 'text-muted-foreground')}>
              {activity.title}
            </span>
          </p>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
            <span className="tabular">{formatDuration(activity.durationMinutes)}</span>
            {spent === undefined ? null : (
              <span className="tabular">Spent {formatMoney(spent, currency)}</span>
            )}
            <FixedBadge stop={stop} />
            {status === 'earlier' ? <Badge tone="warning">Not ticked off</Badge> : null}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button
            size="sm"
            variant={done ? 'ghost' : 'outline'}
            aria-pressed={done}
            aria-label={`Done: ${activity.title}`}
            leadingIcon={<Check aria-hidden="true" />}
            onClick={() => onDone(stop, !done)}
          >
            Done
          </Button>
          {!readOnly && !done ? (
            <Button
              size="sm"
              variant="ghost"
              leadingIcon={<X aria-hidden="true" />}
              aria-label={`Skip ${activity.title}`}
              onClick={(event) => {
                // The next stop moves up into this spot, so a double click would skip two.
                if (event.detail <= 1) onSkip(stop);
              }}
            >
              Skip
            </Button>
          ) : null}
          {!readOnly ? (
            <Button
              size="sm"
              variant="ghost"
              leadingIcon={<Wallet aria-hidden="true" />}
              aria-label={`Cost: add what you spent at ${activity.title}`}
              aria-expanded={costing}
              onClick={() => setCosting((open) => !open)}
            >
              Cost
            </Button>
          ) : null}
          <DetailsButton activity={activity} date={date} size="sm" iconOnly />
        </div>
        {costing ? (
          <CostForm
            stop={stop}
            currency={currency}
            onSave={(amount) => onCost(stop, amount)}
            onClose={() => setCosting(false)}
          />
        ) : null}
      </div>
    </li>
  );
}

export function Timeline({
  stops,
  date,
  currency,
  readOnly,
  ...actions
}: TimelineActions & { stops: readonly DayStop[]; date: string; currency: string; readOnly: boolean }) {
  return (
    <ol className="flex flex-col">
      {stops.map((stop) => (
        <Row
          key={stop.activity.id}
          stop={stop}
          date={date}
          currency={currency}
          readOnly={readOnly}
          {...actions}
        />
      ))}
    </ol>
  );
}
