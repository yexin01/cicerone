/** Things outside the plan that can upset it: the weather and public holidays. */

import { CalendarDays } from 'lucide-react';
import { useId } from 'react';
import { Button } from '../../../components/ui/index.ts';
import { useUiStore, type DistanceUnits } from '../../../lib/stores/ui.ts';
import { formatDate } from '../../../../shared/engine/time.ts';
import type { DestinationBrief } from '../../../../shared/schemas.ts';
import {
  CONCERNS,
  CONDITIONS,
  concernText,
  degrees,
  exposedStops,
  KINDS,
  type RoughDay,
} from '../weather/conditions.ts';

interface Props {
  days: RoughDay[];
  holidays: NonNullable<DestinationBrief['holidays']>;
  attributions: string[];
  units: DistanceUnits;
  /** The assistant can be asked for another plan. */
  canAsk: boolean;
}

export function Cautions({ days, holidays, attributions, units, canAsk }: Props) {
  const id = useId();
  if (days.length === 0 && holidays.length === 0) return null;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="text-subheading">
        Weather and holidays
      </h3>
      <ul className="flex flex-col gap-2">
        {holidays.map((holiday) => (
          <li
            key={`${holiday.date}|${holiday.name}`}
            className="flex gap-2.5 rounded-lg border border-border bg-surface p-3"
          >
            <CalendarDays aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
            <div className="min-w-0">
              <p className="font-semibold break-words">
                {formatDate(holiday.date)}: {holiday.name}
              </p>
              <p className="text-muted-foreground">
                A public holiday. Opening hours and transport can differ.
              </p>
            </div>
          </li>
        ))}
        {days.map(({ day, weather, concern }) => {
          const { Icon } = CONDITIONS[weather.condition];
          const outdoors = exposedStops(day);
          return (
            <li key={day.dayNumber} className="flex gap-2.5 rounded-lg border border-border bg-surface p-3">
              <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-info" />
              <div className="flex min-w-0 flex-col gap-1">
                <p className="font-semibold">
                  Day {day.dayNumber}, {formatDate(day.date)}: {concernText(concern, weather.kind)}
                </p>
                <p className="text-caption text-muted-foreground">
                  {KINDS[weather.kind].label}
                  {weather.kind === 'climate' ? ', not a forecast' : ''}: high{' '}
                  {degrees(weather.tempMaxC, units)}, low {degrees(weather.tempMinC, units)}
                </p>
                <p className="break-words text-muted-foreground">
                  {outdoors.length
                    ? `Outdoors that day: ${outdoors.map((a) => a.title).join(', ')}.`
                    : 'No outdoor stops that day.'}
                </p>
                {canAsk && outdoors.length ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-1 h-auto min-h-9 self-start py-1.5 text-left whitespace-normal pointer-coarse:min-h-11"
                    aria-label={`${CONCERNS[concern].button} (day ${day.dayNumber})`}
                    onClick={() =>
                      useUiStore.getState().askAssistant({
                        dayNumber: day.dayNumber,
                        text: CONCERNS[concern].ask,
                        autoSend: true,
                      })
                    }
                  >
                    {CONCERNS[concern].button}
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {days.length && attributions.length ? (
        <p className="text-xs text-muted-foreground">{attributions.join(' · ')}</p>
      ) : null}
    </section>
  );
}
