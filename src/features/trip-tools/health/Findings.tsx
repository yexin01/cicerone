/** The findings, day by day, each with the stop it is about and the ways out of it. */

import { CircleAlert, Info, TriangleAlert } from 'lucide-react';
import { useDeferredValue, useId, useMemo } from 'react';
import { Button, cn, dayColor } from '../../../components/ui/index.ts';
import { formatDate } from '../../../../shared/engine/time.ts';
import type { ActivityWarning } from '../../../../shared/schemas.ts';
import type { Stop } from '../../../lib/trip/selectors.ts';
import { fixesFor, type Fix, type FixContext } from '../../../lib/trip/fixes.ts';
import type { DayGroup, Item } from './report.ts';

const SEVERITY = {
  error: { Icon: CircleAlert, tone: 'text-danger', label: 'Problem' },
  warn: { Icon: TriangleAlert, tone: 'text-warning', label: 'Warning' },
  info: { Icon: Info, tone: 'text-info', label: 'Note' },
} as const;

export interface FindingActions {
  /** The plan the ways out are for; null when it cannot be changed here. */
  context: FixContext | null;
  /** Whether this way out can be offered on this screen. */
  offers: (fix: Fix) => boolean;
  apply: (fix: Fix, item: Item) => void;
  show: (stop: Stop) => void;
}

function Message({ warning }: { warning: ActivityWarning }) {
  const { Icon, tone, label } = SEVERITY[warning.severity];
  return (
    <p className="flex items-start gap-2">
      <Icon aria-hidden="true" className={cn('mt-0.5 size-4 shrink-0', tone)} />
      <span className="min-w-0 break-words">
        <span className="sr-only">{label}: </span>
        {warning.message}
      </span>
    </p>
  );
}

/**
 * The ways out take a moment to prove, on a long trip with many findings a noticeable one. So the
 * list comes up without them, and each finding works out its own behind whatever is pressed next.
 */
function Fixes({ item, actions }: { item: Item; actions: FindingActions }) {
  const { context } = actions;
  const latest = useMemo(() => (context ? { item, context } : null), [item, context]);
  const asked = useDeferredValue(latest, null);
  const proven = useMemo(() => {
    if (!asked) return [];
    const { warning, stop } = asked.item;
    return fixesFor({ warning, ...(stop ? { activityId: stop.activity.id } : {}) }, asked.context);
  }, [asked]);
  const fixes = proven.filter(actions.offers);
  if (fixes.length === 0) return null;
  const apply = (fix: Fix) => {
    // Pressed twice, or just after another change: this one was proven for the plan before it.
    if (asked === latest) actions.apply(fix, item);
  };
  // Said per button: one way out may move another stop where the next does not.
  const moves = fixes.flatMap((f) =>
    f.kind === 'apply' && f.alsoMoves.length > 0 ? [{ text: f.text, moved: f.alsoMoves.join(', ') }] : [],
  );
  return (
    <div className="flex flex-col gap-1 pl-6">
      <div className="flex flex-wrap gap-2">
        {fixes.map((fix, i) => (
          <Button
            key={fix.text}
            size="sm"
            variant={i === 0 ? 'secondary' : 'outline'}
            className="h-auto min-h-9 max-w-full py-1.5 text-left whitespace-normal pointer-coarse:min-h-11"
            aria-label={item.stop ? `${fix.text} (${item.stop.activity.title})` : undefined}
            onClick={() => apply(fix)}
          >
            {fix.text}
          </Button>
        ))}
      </div>
      {moves.map(({ text, moved }) => (
        <p key={text} className="text-caption text-muted-foreground">
          “{text}” also moves {moved}.
        </p>
      ))}
    </div>
  );
}

const card = 'flex flex-col gap-2.5 rounded-lg border border-border bg-surface p-3';

function Card({ items, actions }: { items: Item[]; actions: FindingActions }) {
  const stop = items[0]?.stop;
  return (
    <li className={card}>
      {stop ? (
        <button
          type="button"
          onClick={() => actions.show(stop)}
          className="-mx-1 -my-1 flex min-h-9 items-baseline gap-2 rounded-md px-1 py-1 text-left hover:bg-muted pointer-coarse:min-h-11 pointer-coarse:items-center"
        >
          <span className="tabular shrink-0 font-semibold text-muted-foreground">{stop.activity.time}</span>
          <span className="min-w-0 font-semibold break-words underline decoration-border-strong underline-offset-4">
            {stop.activity.title}
          </span>
          <span className="sr-only">, show in plan</span>
        </button>
      ) : null}
      {items.map((item) => (
        <div key={item.key} className="flex flex-col gap-2">
          <Message warning={item.warning} />
          <Fixes item={item} actions={actions} />
        </div>
      ))}
    </li>
  );
}

/** One card per stop, and one per finding about the day or the trip. */
function cardsOf(items: Item[]): Item[][] {
  const cards = new Map<string, Item[]>();
  for (const item of items) {
    const key = item.stop?.activity.id ?? item.key;
    cards.set(key, [...(cards.get(key) ?? []), item]);
  }
  return [...cards.values()];
}

function Day({ group, actions }: { group: DayGroup; actions: FindingActions }) {
  const id = useId();
  const { dayNumber, date } = group;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h4 id={id} className="flex items-center gap-2 text-caption font-semibold text-muted-foreground">
        {dayNumber === null ? (
          'The whole trip'
        ) : (
          <>
            <span
              aria-hidden="true"
              className="size-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: dayColor(dayNumber).bg }}
            />
            Day {dayNumber}
            {date ? ` · ${formatDate(date)}` : ''}
          </>
        )}
      </h4>
      <ul className="flex flex-col gap-2">
        {cardsOf(group.items).map((items) => (
          <Card key={items[0]!.stop?.activity.id ?? items[0]!.key} items={items} actions={actions} />
        ))}
      </ul>
    </section>
  );
}

export function Findings({ groups, actions }: { groups: DayGroup[]; actions: FindingActions }) {
  return (
    <div className="flex flex-col gap-4">
      {groups.map((group) => (
        <Day key={group.dayNumber ?? 'trip'} group={group} actions={actions} />
      ))}
    </div>
  );
}
