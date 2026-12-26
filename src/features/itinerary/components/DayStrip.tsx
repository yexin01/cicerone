/** The days at a glance, and the way to look at one of them. Stays in reach while scrolling. */

import { useLayoutEffect, useRef } from 'react';
import { cn, dayColor } from '../../../components/ui/index.ts';
import { formatDate } from '../../../../shared/engine/time.ts';
import type { DayPlan } from '../../../../shared/schemas.ts';
import { DayWeather } from '../../trip-tools/index.ts';
import { useTimeline } from '../context.ts';
import { needsAttention } from '../model/fixes.ts';

export interface DayStripProps {
  days: DayPlan[];
  /** `null` = all days. */
  selected: number | null;
  onSelect: (dayNumber: number | null) => void;
  /** The date at the destination: on a day that is over there is nothing left to check. */
  today: string;
}

const pill = (selected: boolean) =>
  cn(
    'relative flex h-full min-w-36 flex-col gap-0.5 rounded-lg border px-2.5 py-1.5 text-left transition-colors',
    selected ? 'border-primary bg-primary-subtle' : 'border-border bg-surface hover:border-border-strong',
  );

/** The button covers its whole pill, while the weather stays outside its name. */
const stretched = 'text-sm font-bold after:absolute after:inset-0 after:rounded-lg';

export function DayStrip({ days, selected, onSelect, today }: DayStripProps) {
  const { tripId, kit } = useTimeline();
  const list = useRef<HTMLDivElement>(null);
  const multiCity = new Set(days.map((d) => d.city).filter(Boolean)).size > 1;
  const stops = days.reduce((sum, d) => sum + d.activities.length, 0);

  // Keep the chosen day in view without scrolling anything but the strip itself.
  useLayoutEffect(() => {
    const box = list.current;
    const chosen = box?.querySelector('[aria-pressed="true"]')?.closest<HTMLElement>('[data-pill]');
    if (!box || !chosen) return;
    const left = chosen.offsetLeft;
    if (left < box.scrollLeft) box.scrollLeft = left - 8;
    else if (left + chosen.offsetWidth > box.scrollLeft + box.clientWidth) {
      box.scrollLeft = left + chosen.offsetWidth - box.clientWidth + 8;
    }
  }, [selected]);

  return (
    <div
      ref={list}
      role="group"
      aria-label="Days shown"
      // scroll padding, or snapping would scroll the first pill flush against the edge
      className="relative flex snap-x scroll-px-3 items-stretch gap-2 overflow-x-auto px-3 py-2 [scrollbar-width:thin] sm:scroll-px-4 sm:px-4"
    >
      <div data-pill="" className="shrink-0 snap-start">
        <div className={cn(pill(selected === null), 'min-w-22')}>
          <button
            type="button"
            aria-pressed={selected === null}
            aria-describedby="days-all"
            className={stretched}
            onClick={() => onSelect(null)}
          >
            All days
          </button>
          <span id="days-all" className="text-xs text-muted-foreground">
            {days.length} days
            <br />
            {stops} {stops === 1 ? 'stop' : 'stops'}
          </span>
        </div>
      </div>
      {days.map((day) => {
        const n = day.dayNumber;
        const attention = day.date < today ? 0 : day.activities.filter(needsAttention).length;
        const described = `strip-day-${n}`;
        return (
          <kit.DayTarget key={n} dayNumber={n} className="shrink-0 snap-start">
            <div data-pill="" className={pill(selected === n)}>
              <span className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="size-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: dayColor(n).bg }}
                />
                <button
                  type="button"
                  aria-pressed={selected === n}
                  aria-describedby={described}
                  className={stretched}
                  onClick={() => onSelect(selected === n ? null : n)}
                >
                  Day {n}
                </button>
                {attention > 0 ? (
                  <span aria-hidden="true" className="ml-auto size-2 rounded-full bg-warning" />
                ) : null}
              </span>
              <span id={described} className="max-w-40 text-xs text-muted-foreground">
                <span className="block whitespace-nowrap">
                  {formatDate(day.date, undefined, { weekday: 'short', day: 'numeric', month: 'short' })}
                  {' · '}
                  {day.activities.length} {day.activities.length === 1 ? 'stop' : 'stops'}
                </span>
                {multiCity && day.city ? <span className="block truncate">{day.city}</span> : null}
                {attention > 0 ? <span className="sr-only">, {attention} to check</span> : null}
              </span>
              {/* room for two lines from the start, so that nothing shifts when the weather arrives */}
              <span className="block min-h-8 max-w-40 text-xs leading-tight [&>span]:flex-nowrap [&>span]:text-xs">
                <DayWeather tripId={tripId} dayNumber={n} compact narrow />
              </span>
            </div>
          </kit.DayTarget>
        );
      })}
    </div>
  );
}
