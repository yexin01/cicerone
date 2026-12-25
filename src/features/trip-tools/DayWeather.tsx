/**
 * One day's weather: a compact chip that opens the details, a narrower one for tight places, or
 * the full card.
 */

import { Droplets } from 'lucide-react';
import { useId } from 'react';
import { Button, Popover, Skeleton, cn } from '../../components/ui/index.ts';
import { useTrip } from '../../lib/stores/trips.ts';
import { useDistanceUnits, type DistanceUnits } from '../../lib/stores/ui.ts';
import type { DailyWeather } from '../../../shared/schemas.ts';
import { CONDITIONS, concernOf, degrees, describeWeather, rainChance } from './weather/conditions.ts';
import { useDayWeather } from './weather/useTripWeather.ts';
import { WeatherCard } from './weather/WeatherCard.tsx';

/** A chance of rain below this is not worth the room on a chip. */
const WORTH_SAYING = 20;

function Summary({
  weather,
  units,
  narrow,
}: {
  weather: DailyWeather;
  units: DistanceUnits;
  narrow: boolean;
}) {
  const { Icon } = CONDITIONS[weather.condition];
  const rain = rainChance(weather);
  const concern = concernOf(weather);
  // The spaces keep the figures apart where this is read out as one string.
  return (
    <span aria-hidden={narrow || undefined} className="inline-flex flex-wrap items-center gap-x-1.5">
      <Icon aria-hidden="true" className={cn('size-4 shrink-0', concern && 'text-warning')} />
      <span className="tabular whitespace-nowrap">
        {degrees(weather.tempMaxC, units)}
        {narrow ? ' ' : ' / '}
        {degrees(weather.tempMinC, units)}
      </span>{' '}
      {rain !== null && rain >= WORTH_SAYING ? (
        <span className="tabular inline-flex items-center gap-0.5 whitespace-nowrap">
          <Droplets aria-hidden="true" className="size-3 shrink-0" />
          {rain}%
        </span>
      ) : null}{' '}
      {weather.kind === 'climate' ? <span className="whitespace-nowrap">typical</span> : null}
    </span>
  );
}

export interface DayWeatherProps {
  tripId: string;
  dayNumber: number;
  compact?: boolean;
  /** The smallest form, for the day strip: text only, nothing to press. */
  narrow?: boolean;
}

export function DayWeather({ tripId, dayNumber, compact = false, narrow = false }: DayWeatherProps) {
  const trip = useTrip(tripId);
  const units = useDistanceUnits();
  const { weather, attribution, status, refetch } = useDayWeather(tripId, dayNumber);
  const descriptionId = useId();
  const day = trip?.days.find((d) => d.dayNumber === dayNumber);
  if (!day || status === 'none') return null;
  const small = compact || narrow;

  if (status === 'loading') {
    return <Skeleton className={small ? 'h-4 w-20' : 'h-28 w-full'} aria-label="Loading weather" />;
  }
  if (!weather) {
    const reason =
      status === 'offline'
        ? 'Weather needs a connection'
        : status === 'error'
          ? 'Weather unavailable'
          : 'No weather for this day';
    return (
      <span className="inline-flex flex-wrap items-center gap-x-2 text-caption text-muted-foreground">
        {reason}
        {status === 'error' && !narrow ? (
          <Button size="sm" variant="link" className="h-auto p-0" onClick={refetch}>
            Retry weather
          </Button>
        ) : null}
      </span>
    );
  }

  const description = describeWeather(weather, units);
  if (narrow) {
    return (
      <span className="inline-flex text-caption text-muted-foreground" title={description}>
        <Summary weather={weather} units={units} narrow />
        <span className="sr-only">{description}</span>
      </span>
    );
  }
  if (!compact) {
    return (
      <WeatherCard tripId={tripId} day={day} weather={weather} attribution={attribution} units={units} />
    );
  }
  return (
    <>
      <Popover
        label={`Weather for day ${dayNumber}`}
        align="start"
        className="w-80"
        trigger={
          // Named by what it shows, so that saying it aloud works; the sentence describes it.
          <button
            type="button"
            aria-describedby={descriptionId}
            title={description}
            className="relative inline-flex min-h-7 items-center rounded-md text-caption text-muted-foreground hover:text-foreground pointer-coarse:after:absolute pointer-coarse:after:-inset-2"
          >
            <span className="sr-only">Day {dayNumber} weather.</span>{' '}
            <Summary weather={weather} units={units} narrow={false} />
          </button>
        }
      >
        {(close) => (
          <WeatherCard
            tripId={tripId}
            day={day}
            weather={weather}
            attribution={attribution}
            units={units}
            onAsk={close}
          />
        )}
      </Popover>
      <span id={descriptionId} hidden>
        {description}
      </span>
    </>
  );
}
