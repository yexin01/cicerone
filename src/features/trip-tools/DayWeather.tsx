// Walking-skeleton version: the trip-tools workstream (U1b) replaces this file and keeps the props.
import {
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Sun,
  Wind,
  type LucideIcon,
} from 'lucide-react';
import { Skeleton } from '../../components/ui/index.ts';
import { useWeather } from '../../lib/api/queries.ts';
import { useTrip } from '../../lib/stores/trips.ts';
import { useDistanceUnits } from '../../lib/stores/ui.ts';
import { locatedStops } from '../../lib/trip/selectors.ts';
import { formatDate } from '../../../shared/engine/time.ts';
import type { DailyWeather } from '../../../shared/schemas.ts';

const CONDITIONS: Record<DailyWeather['condition'], [string, LucideIcon]> = {
  clear: ['Clear', Sun],
  partly_cloudy: ['Partly cloudy', CloudSun],
  cloudy: ['Cloudy', Cloud],
  fog: ['Fog', CloudFog],
  drizzle: ['Drizzle', CloudDrizzle],
  rain: ['Rain', CloudRain],
  heavy_rain: ['Heavy rain', CloudRain],
  snow: ['Snow', CloudSnow],
  thunderstorm: ['Thunderstorm', CloudLightning],
  windy: ['Windy', Wind],
  unknown: ['Unclear', Cloud],
};

const KINDS = { forecast: 'Forecast', climate: 'Typical for the date', observed: 'Recorded' } as const;

export function DayWeather({
  tripId,
  dayNumber,
  compact = false,
}: {
  tripId: string;
  dayNumber: number;
  compact?: boolean;
}) {
  const trip = useTrip(tripId);
  const units = useDistanceUnits();
  const date = trip?.days.find((d) => d.dayNumber === dayNumber)?.date;
  const at = trip?.center ?? (trip ? locatedStops(trip, dayNumber)[0]?.activity.coordinates : undefined);
  const query = useWeather(date && at ? { lat: at.lat, lng: at.lng, start: date, end: date } : null);
  if (!date || !at) return null;
  if (query.isPending) return <Skeleton className="h-5 w-24" aria-label="Loading weather" />;
  const weather = query.data?.days.find((d) => d.date === date);
  if (!weather) return <span className="text-caption text-muted-foreground">Weather unavailable</span>;

  const degrees = (celsius: number) =>
    `${Math.round(units === 'imperial' ? (celsius * 9) / 5 + 32 : celsius)}°`;
  const [condition, Icon] = CONDITIONS[weather.condition];
  const rain = weather.precipProbability;
  const description = `${KINDS[weather.kind]} for ${formatDate(date)}: ${condition}, high ${degrees(
    weather.tempMaxC,
  )}, low ${degrees(weather.tempMinC)}${rain === undefined ? '' : `, ${Math.round(rain)}% chance of rain`}`;

  return (
    <span
      className="inline-flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground"
      title={description}
    >
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      <span aria-hidden="true" className="tabular">
        {degrees(weather.tempMaxC)} / {degrees(weather.tempMinC)}
        {rain === undefined || rain < 20 ? '' : `, ${Math.round(rain)}% rain`}
        {weather.kind === 'climate' ? ' (typical)' : ''}
      </span>
      {compact ? null : <span aria-hidden="true">{weather.summary ?? condition}</span>}
      <span className="sr-only">{description}</span>
    </span>
  );
}
