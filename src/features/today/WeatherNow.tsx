/** The sky now and over the next hours, as far as the forecast goes. Shown live, never stored. */

import {
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Sun,
  Umbrella,
  Wind,
  type LucideIcon,
} from 'lucide-react';
import { Button, Card, ExternalLink, Skeleton } from '../../components/ui/index.ts';
import { useWeather } from '../../lib/api/queries.ts';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';
import { useDistanceUnits } from '../../lib/stores/ui.ts';
import { addDays, parseTime } from '../../../shared/engine/time.ts';
import type { LatLng, WeatherCondition } from '../../../shared/schemas.ts';

const CONDITIONS: Record<WeatherCondition, [string, LucideIcon]> = {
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

const WET: ReadonlySet<WeatherCondition> = new Set(['drizzle', 'rain', 'heavy_rain', 'thunderstorm', 'snow']);
const HOURS_AHEAD = 6;
const RAIN_LIKELY = 50;

export function WeatherNow({
  at,
  date,
  minutes,
}: {
  at: LatLng | undefined;
  date: string;
  /** Minutes since midnight where the traveler is. */
  minutes: number;
}) {
  const online = useOnlineStatus();
  const units = useDistanceUnits();
  const query = useWeather(
    online && at ? { lat: at.lat, lng: at.lng, start: date, end: addDays(date, 1), hourly: true } : null,
  );
  if (!at) return null;

  const degrees = (celsius: number) =>
    `${Math.round(units === 'imperial' ? (celsius * 9) / 5 + 32 : celsius)}°`;
  const today = query.data?.days.find((d) => d.date === date);
  const hour = Math.floor(minutes / 60);
  const hourly = (query.data?.days ?? []).flatMap((day) =>
    (day.hourly ?? []).map((h) => ({ ...h, date: day.date })),
  );
  const from = hourly.findIndex((h) => h.date === date && Math.floor(parseTime(h.time) / 60) === hour);
  // What is usual for the date says nothing about this hour: no "now" or "next hours" from it.
  const forecast = today?.kind !== 'climate';
  const ahead = !forecast || from === -1 ? [] : hourly.slice(from, from + HOURS_AHEAD + 1);
  const [current, ...coming] = ahead;
  const wet = ahead.find((h) => WET.has(h.condition) || (h.precipProbability ?? 0) >= RAIN_LIKELY);
  const dailyWet = ahead.length === 0 && today && (today.precipProbability ?? 0) >= RAIN_LIKELY;
  const snow = (wet ?? today)?.condition === 'snow';
  const advice = snow ? 'dress warmly' : 'take an umbrella';
  const AdviceIcon = snow ? CloudSnow : Umbrella;

  let content;
  if (!online) {
    content = <p className="text-sm text-muted-foreground">The forecast needs a connection.</p>;
  } else if (query.isPending) {
    content = <Skeleton className="h-16 w-full" aria-label="Loading weather" />;
  } else if (query.isError && !query.data) {
    content = (
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
        <p>The forecast could not be loaded.</p>
        <Button size="sm" variant="outline" loading={query.isFetching} onClick={() => void query.refetch()}>
          Try again
        </Button>
      </div>
    );
  } else if (!today) {
    content = <p className="text-sm text-muted-foreground">No forecast is available for today.</p>;
  } else {
    const shown = current ?? today;
    const [condition, Icon] = CONDITIONS[shown.condition];
    content = (
      <>
        <div className="flex items-center gap-3">
          <Icon aria-hidden="true" className="size-9 shrink-0 text-primary" />
          <div className="flex min-w-0 flex-col">
            <p className="tabular text-heading">
              {current ? (
                degrees(current.tempC)
              ) : (
                <>
                  <span className="sr-only">High </span>
                  {degrees(today.tempMaxC)} / <span className="sr-only">low </span>
                  {degrees(today.tempMinC)}
                </>
              )}
              <span className="ml-2 text-base font-normal">{condition}</span>
            </p>
            {current || !forecast ? (
              <p className="text-caption text-muted-foreground">
                {forecast ? '' : 'Typical for the date, not a forecast. '}
                {current ? `High ${degrees(today.tempMaxC)}, low ${degrees(today.tempMinC)}` : ''}
              </p>
            ) : null}
          </div>
        </div>
        {forecast && wet ? (
          <p className="flex items-center gap-2 text-sm font-semibold text-info">
            <AdviceIcon aria-hidden="true" className="size-4 shrink-0" />
            {wet === current
              ? `${snow ? 'Snowing' : 'Wet'} now: ${advice}.`
              : `${snow ? 'Snow' : 'Rain'} likely from ${wet.time}: ${advice}.`}
          </p>
        ) : forecast && dailyWet ? (
          <p className="flex items-center gap-2 text-sm font-semibold text-info">
            <AdviceIcon aria-hidden="true" className="size-4 shrink-0" />
            {snow ? 'Snow' : 'Rain'} likely today: {advice}.
          </p>
        ) : null}
        {coming.length > 0 ? (
          // Scrolls sideways on a narrow screen, so it takes focus for the arrow keys; `relative` keeps the
          // words for screen readers inside it, or they widen the whole page.
          <ul
            aria-label="Next hours"
            tabIndex={0}
            className="relative flex justify-between gap-2 overflow-x-auto"
          >
            {coming.map((h) => {
              const [label, HourIcon] = CONDITIONS[h.condition];
              return (
                <li
                  key={`${h.date} ${h.time}`}
                  className="flex min-w-11 flex-col items-center gap-0.5 text-caption"
                >
                  <span className="tabular text-muted-foreground">{h.time}</span>
                  <HourIcon aria-hidden="true" className="size-4" />
                  <span className="sr-only">{label},</span>
                  <span className="tabular font-semibold">{degrees(h.tempC)}</span>
                  {(h.precipProbability ?? 0) >= 20 ? (
                    <span className="tabular text-info">
                      {Math.round(h.precipProbability ?? 0)}%<span className="sr-only"> chance of rain</span>
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
      </>
    );
  }

  const attribution = online ? query.data?.attribution : undefined;
  return (
    <Card as="section" aria-labelledby="today-weather" className="flex flex-col gap-3 p-4">
      <h2 id="today-weather" className="text-subheading">
        Weather
      </h2>
      {content}
      {attribution ? (
        <p className="text-xs text-muted-foreground">
          {attribution.includes('Open-Meteo') ? (
            <ExternalLink href="https://open-meteo.com/" showHost={false} plain className="text-inherit">
              {attribution}
            </ExternalLink>
          ) : (
            attribution
          )}
        </p>
      ) : null}
    </Card>
  );
}
