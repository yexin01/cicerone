/** A day's title line: what it is, what it costs in time and money, and what can be done with it. */

import { Ellipsis, Eraser, Pencil, Plus, TriangleAlert, WandSparkles } from 'lucide-react';
import { useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  Button,
  Field,
  IconButton,
  Input,
  Menu,
  MenuItem,
  MenuSeparator,
  Textarea,
  VisuallyHidden,
  dayColor,
} from '../../../components/ui/index.ts';
import { formatDate } from '../../../../shared/engine/time.ts';
import { formatDistance, formatDuration, formatMoney } from '../../../../shared/format.ts';
import type { DayPlan } from '../../../../shared/schemas.ts';
import { DayWeather, OptimizeDayButton } from '../../trip-tools/index.ts';
import { useTimeline } from '../context.ts';
import { dayStats } from '../model/dayStats.ts';

export function DayHeader({
  day,
  currency,
  headingId,
  over,
}: {
  day: DayPlan;
  currency: string;
  headingId: string;
  over: boolean;
}) {
  const { tripId, editable, actions, open, units } = useTimeline();
  const [editing, setEditing] = useState(false);
  const n = day.dayNumber;
  // What is over cannot be planned again, and a day with nothing on it offers to be planned below.
  const replannable = editable && !over && day.activities.length > 0;
  const color = dayColor(n);
  const stats = dayStats(day);

  return (
    <header className="flex flex-col gap-2">
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full font-mono text-base font-bold"
          style={{ backgroundColor: color.bg, color: color.fg }}
        >
          {n}
        </span>
        <div className="min-w-0 flex-1">
          <h2 id={headingId} data-focus={`day:${n}`} tabIndex={-1} className="scroll-mt-40 text-subheading">
            <VisuallyHidden>Day {n},</VisuallyHidden>{' '}
            {formatDate(day.date, undefined, { weekday: 'long', day: 'numeric', month: 'long' })}
          </h2>
          <div className="flex flex-wrap items-center gap-x-3 text-caption text-muted-foreground empty:hidden">
            {day.city ? <span>{day.city}</span> : null}
            <span className="min-w-0 [&>span]:flex-nowrap">
              <DayWeather tripId={tripId} dayNumber={n} compact />
            </span>
          </div>
        </div>
        {editable ? (
          <Menu
            label={`Day ${n} actions`}
            align="end"
            trigger={
              <IconButton label={`Day ${n} actions`} tooltip={false} data-focus={`daymenu:${n}`}>
                <Ellipsis aria-hidden="true" />
              </IconButton>
            }
          >
            <MenuItem icon={<Plus aria-hidden="true" />} onSelect={() => open({ kind: 'add', dayNumber: n })}>
              Add a stop
            </MenuItem>
            <MenuItem icon={<Pencil aria-hidden="true" />} onSelect={() => setEditing(true)}>
              Edit title and summary
            </MenuItem>
            {replannable ? (
              <MenuItem
                icon={<WandSparkles aria-hidden="true" />}
                onSelect={() => open({ kind: 'refine', dayNumber: n })}
              >
                Re-plan this day
              </MenuItem>
            ) : null}
            <MenuSeparator />
            <MenuItem
              danger
              icon={<Eraser aria-hidden="true" />}
              disabled={day.activities.length === 0}
              onSelect={() => actions.clear(n)}
            >
              Clear day
            </MenuItem>
          </Menu>
        ) : null}
      </div>

      {editing && editable ? (
        <DayTitleForm
          day={day}
          onDone={(patch) => {
            if (patch) actions.editDay(n, patch);
            setEditing(false);
            requestAnimationFrame(() => document.getElementById(headingId)?.focus());
          }}
        />
      ) : (
        <>
          {day.title ? <p className="text-sm font-semibold break-words">{day.title}</p> : null}
          {day.summary ? (
            <p className="text-caption break-words text-muted-foreground">{day.summary}</p>
          ) : null}
        </>
      )}

      {day.activities.length > 0 ? (
        <ul
          aria-label={`Day ${n} at a glance`}
          className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted-foreground tabular"
        >
          {stats.minutesOut === null ? null : (
            <li>
              <span className="font-mono">
                {stats.outFrom}–{stats.outUntil}
              </span>
              <span>, {formatDuration(stats.minutesOut)}</span>
            </li>
          )}
          {stats.walkMeters === null ? null : (
            <li>
              {stats.walkEstimated ? 'about ' : ''}
              {formatDistance(stats.walkMeters, units)} on foot
            </li>
          )}
          {stats.spend > 0 ? (
            <li>
              {formatMoney(stats.spend, currency)}
              {stats.spendEstimated ? ' est.' : ''}
            </li>
          ) : null}
          {stats.attention > 0 && !over ? (
            <li className="inline-flex items-center gap-1 font-semibold text-warning">
              <TriangleAlert aria-hidden="true" className="size-3.5" />
              {stats.attention} to check
            </li>
          ) : null}
        </ul>
      ) : null}

      {replannable ? (
        <div className="-ml-2 flex flex-wrap gap-1">
          {day.activities.length > 1 ? <OptimizeDayButton tripId={tripId} dayNumber={n} /> : null}
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<WandSparkles aria-hidden="true" />}
            aria-label={`Re-plan day ${n}`}
            onClick={() => open({ kind: 'refine', dayNumber: n })}
          >
            Re-plan
          </Button>
        </div>
      ) : null}
    </header>
  );
}

function DayTitleForm({
  day,
  onDone,
}: {
  day: DayPlan;
  onDone: (patch: { title: string; summary: string } | null) => void;
}) {
  const [title, setTitle] = useState(day.title ?? '');
  const [summary, setSummary] = useState(day.summary ?? '');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onDone({ title: title.trim(), summary: summary.trim() });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    onDone(null);
  };
  return (
    <form
      aria-label={`Edit day ${day.dayNumber}`}
      className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-3"
      onSubmit={submit}
      onKeyDown={onKeyDown}
    >
      <Field label="Day title">
        <Input value={title} maxLength={120} autoFocus onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label="Summary">
        <Textarea value={summary} maxLength={600} rows={3} onChange={(e) => setSummary(e.target.value)} />
      </Field>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onDone(null)}>
          Cancel
        </Button>
        <Button type="submit">Save</Button>
      </div>
    </form>
  );
}
