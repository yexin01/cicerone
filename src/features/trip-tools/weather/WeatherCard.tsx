/** Everything about one day's weather, and what it means for the stops. */

import { MessageCircle } from 'lucide-react';
import { Badge, Button } from '../../../components/ui/index.ts';
import { useCapabilities } from '../../../lib/config.ts';
import { useTripMeta } from '../../../lib/stores/trips.ts';
import { useUiStore, type DistanceUnits } from '../../../lib/stores/ui.ts';
import type { DailyWeather, DayPlan } from '../../../../shared/schemas.ts';
import {
  CONCERNS,
  CONDITIONS,
  KINDS,
  concernOf,
  concernText,
  degrees,
  exposedStops,
  rainChance,
} from './conditions.ts';

const KPH_PER_MPH = 1.609344;

function facts(weather: DailyWeather, units: DistanceUnits): Array<[string, string]> {
  const rain = rainChance(weather);
  const wind = weather.windKph;
  const found: Array<[string, string] | null> = [
    ['High', degrees(weather.tempMaxC, units)],
    ['Low', degrees(weather.tempMinC, units)],
    rain === null ? null : [weather.kind === 'climate' ? 'Days with rain' : 'Chance of rain', `${rain}%`],
    wind === undefined
      ? null
      : ['Wind', units === 'imperial' ? `${Math.round(wind / KPH_PER_MPH)} mph` : `${Math.round(wind)} km/h`],
    weather.uvIndex === undefined ? null : ['UV index', String(Math.round(weather.uvIndex))],
    // Times come as "2026-05-04T06:05" or "06:05".
    weather.sunrise ? ['Sunrise', weather.sunrise.slice(-5)] : null,
    weather.sunset ? ['Sunset', weather.sunset.slice(-5)] : null,
  ];
  return found.filter((fact) => fact !== null);
}

export interface WeatherCardProps {
  tripId: string;
  day: DayPlan;
  weather: DailyWeather;
  attribution: string | undefined;
  units: DistanceUnits;
  /** After the assistant has been asked, e.g. to close the popover the card is in. */
  onAsk?: () => void;
}

export function WeatherCard({ tripId, day, weather, attribution, units, onAsk }: WeatherCardProps) {
  const readOnly = useTripMeta(tripId)?.ephemeral === true;
  const { status, canPlan } = useCapabilities();
  const { Icon, label } = CONDITIONS[weather.condition];
  const concern = concernOf(weather);
  const outdoors = exposedStops(day);
  const canAsk = !readOnly && (canPlan || status === 'loading');

  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="flex items-center gap-3">
        <Icon aria-hidden="true" className="size-8 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          <p className="text-subheading">{label}</p>
          <p>
            <Badge variant={weather.kind === 'forecast' ? 'subtle' : 'outline'}>
              {KINDS[weather.kind].label}
            </Badge>
          </p>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
        {facts(weather, units).map(([name, value]) => (
          <div key={name} className="flex justify-between gap-2">
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="tabular font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-caption text-muted-foreground">
        {KINDS[weather.kind].explain}
        {weather.summary ? ` ${weather.summary}` : ''}
      </p>
      {concern ? (
        <div className="flex flex-col gap-2 rounded-lg bg-warning-subtle p-3">
          <p className="font-semibold">{concernText(concern, weather.kind)}.</p>
          <p className="break-words">
            {outdoors.length
              ? `Outdoors that day: ${outdoors.map((a) => a.title).join(', ')}.`
              : 'None of that day’s stops is outdoors.'}
          </p>
          {canAsk && outdoors.length ? (
            <Button
              size="sm"
              variant="outline"
              className="h-auto min-h-9 self-start py-1.5 text-left whitespace-normal pointer-coarse:min-h-11"
              leadingIcon={<MessageCircle aria-hidden="true" />}
              onClick={() => {
                onAsk?.();
                useUiStore
                  .getState()
                  .askAssistant({ dayNumber: day.dayNumber, text: CONCERNS[concern].ask, autoSend: true });
              }}
            >
              {CONCERNS[concern].button}
            </Button>
          ) : null}
        </div>
      ) : null}
      {attribution ? <p className="text-xs text-muted-foreground">{attribution}</p> : null}
    </div>
  );
}
