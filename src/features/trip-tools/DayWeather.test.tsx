import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { beforeEach, describe, expect, it } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import type { DailyWeather } from '../../../shared/schemas.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import {
  createQueryWrapper,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  url,
  weatherDays,
} from '../../test/msw/server.ts';
import { DayWeather } from './index.ts';
import { weatherRequests } from './weather/useTripWeather.ts';

const server = setupMswServer();
beforeEach(() => {
  resetDataLayer();
  useTripsStore.getState().createTrip(sampleItinerary());
});

/** Every day of the range with these properties. */
function answering(extra: Partial<DailyWeather>) {
  server.use(
    http.get(url(API_PATHS.weather), ({ request }) => {
      const query = new URL(request.url).searchParams;
      return HttpResponse.json({
        days: weatherDays(query.get('start') ?? '', query.get('end') ?? '').map((d) => ({ ...d, ...extra })),
        provider: 'open-meteo',
        attribution: 'Weather data by Open-Meteo.com',
      });
    }),
  );
}
const show = (props: { dayNumber?: number; compact?: boolean; narrow?: boolean } = {}) =>
  render(<DayWeather tripId="trip-florence" dayNumber={2} {...props} />, { wrapper: createQueryWrapper() });
const chip = () => screen.findByRole('button', { name: /^Day 2 weather\./ });

describe('weatherRequests', () => {
  it('asks once for days in the same area and again for another town', () => {
    const trip = sampleItinerary();
    expect(weatherRequests(trip)).toEqual([
      { params: { lat: 43.77, lng: 11.26, start: '2026-05-04', end: '2026-05-05' }, dayNumbers: [1, 2] },
    ]);
    trip.days[1]!.activities.forEach((a) => (a.coordinates = { lat: 45.44, lng: 12.33 }));
    expect(weatherRequests(trip)).toHaveLength(2);
  });

  it('stays in the valley a town lies in', () => {
    const trip = sampleItinerary();
    const innsbruck = { lat: 47.2685, lng: 11.3933 };
    trip.days.forEach((day) => day.activities.forEach((a) => (a.coordinates = innsbruck)));
    const [request] = weatherRequests(trip);
    // 47.3, 11.4 is on the mountain above it, about 1,000 m higher
    expect(request?.params).toMatchObject({ lat: 47.27, lng: 11.39 });
  });
});

describe('DayWeather', () => {
  it('opens the day from a chip that says it is a forecast, with the attribution', async () => {
    show({ compact: true });
    const button = await chip();
    // named by the figures on it, and described by the whole sentence
    expect(button).toHaveAccessibleName(/^Day 2 weather\. 22° \/ 12°/);
    expect(button).toHaveAccessibleDescription(/Forecast for .+: Clear, high 22°, low 12°/);
    await userEvent.click(button);
    const card = screen.getByRole('dialog', { name: 'Weather for day 2' });
    expect(card).toHaveTextContent('A forecast for this date. It can still change.');
    expect(card).toHaveTextContent('Weather data by Open-Meteo.com');
    expect(screen.queryByRole('button', { name: /Ask Cicerone/ })).not.toBeInTheDocument();
  });

  it('never presents typical weather as a forecast', async () => {
    answering({ kind: 'climate', precipProbability: 40 });
    show();
    expect(await screen.findByText('Typical weather')).toBeVisible();
    expect(screen.getByText(/Not a forecast/)).toBeVisible();
    expect(screen.getByText('Days with rain')).toBeVisible();
    expect(screen.queryByText('Chance of rain')).not.toBeInTheDocument();
  });

  it('marks typical and recorded weather on the chip', async () => {
    answering({ kind: 'climate', precipProbability: 40 });
    show({ compact: true });
    const button = await chip();
    expect(button).toHaveTextContent('typical');
    expect(button).toHaveAccessibleName(/40%.*typical/);
    expect(button).toHaveAccessibleDescription(/rain on about 40% of such days/);
    expect(button).not.toHaveAccessibleDescription(/chance of rain/);
  });

  it('labels records as records', async () => {
    answering({ kind: 'observed' });
    show();
    expect(await screen.findByText('Recorded')).toBeVisible();
  });

  it('names the outdoor stops on a wet day and asks for another version', async () => {
    answering({ condition: 'rain', precipProbability: 80 });
    show();
    expect(await screen.findByText('Rain is likely.')).toBeVisible();
    expect(screen.getByText('Outdoors that day: Boboli Gardens.')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Ask Cicerone for a rainy-day version' }));
    expect(useUiStore.getState().chatRequest).toMatchObject({
      dayNumber: 2,
      autoSend: true,
    });
    expect(useUiStore.getState().chatRequest?.text).toContain('rain');
  });

  it('warns of extreme heat too', async () => {
    answering({ tempMaxC: 37 });
    show();
    expect(await screen.findByText('It will be very hot.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Ask Cicerone to plan around the heat' })).toBeVisible();
  });

  it('makes nothing up about a sky the service did not describe', async () => {
    answering({ condition: 'unknown' });
    show();
    expect(await screen.findByText('Conditions unknown')).toBeVisible();
  });

  it('is a small line without controls in the narrow form', async () => {
    answering({ condition: 'rain', precipProbability: 80 });
    show({ compact: true, narrow: true });
    expect(await screen.findByText(/80% chance of rain/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('says when the weather cannot be had, and tries again', async () => {
    server.use(
      http.get(
        url(API_PATHS.weather),
        () => HttpResponse.json({ error: { code: 'provider_error', message: 'Down.' } }, { status: 502 }),
        { once: true },
      ),
    );
    show({ compact: true });
    expect(await screen.findByText('Weather unavailable')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Retry weather' }));
    await waitFor(async () => expect(await chip()).toBeVisible());
  });
});
