// The same build against what other kinds of deployment answer on /api/config. Data still comes
// from the demo server; only what the app believes about it changes.
import type { Page } from '@playwright/test';
import type { PublicConfig } from '../shared/api.ts';
import { ask, openView, planTrip, stopList } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

const features = {
  llm: true,
  googlePlaces: false,
  googleRoutes: false,
  googleWeather: false,
  googleMapsJs: false,
  supabase: false,
  webSearch: false,
  events: false,
  authRequired: false,
};

const google = (eea: boolean): PublicConfig => ({
  mode: 'live',
  version: '2.0.0',
  features: { ...features, googlePlaces: true, googleMapsJs: true },
  placeDetailsUi: eea ? 'google_ui_kit' : 'api',
  googleMaps: { browserKey: 'not-a-real-key', eea },
  providers: { places: 'google', routing: 'google', weather: 'google' },
});

const VARIANTS = [
  {
    name: 'open data without a language model',
    config: {
      mode: 'live',
      version: '2.0.0',
      features: { ...features, llm: false },
      placeDetailsUi: 'api',
      providers: { places: 'osm', routing: 'osrm', weather: 'open-meteo' },
      attributions: ['Geocoding by Photon'],
    } satisfies PublicConfig,
    credit: 'Geocoding by Photon',
    map: 'leaflet',
    planning: false,
  },
  {
    name: 'Google outside the EEA',
    config: google(false),
    credit: 'Google Maps',
    map: 'google',
    planning: true,
  },
  { name: 'Google in the EEA', config: google(true), credit: null, map: 'google', planning: true },
] as const;

const pretend = (page: Page, config: PublicConfig) =>
  page.route('**/api/config', (route) => route.fulfill({ json: config }));

for (const variant of VARIANTS) {
  test(variant.name, async ({ page, expectProblem }) => {
    // Google's script cannot be reached from here, so the map has to manage without it.
    if (variant.map === 'google') expectProblem(/maps\.googleapis\.com/);
    const trip = await planTrip(page);
    await pretend(page, variant.config);
    await page.goto(trip);
    await expect(stopList(page, 1)).toBeVisible();

    await page.getByRole('button', { name: 'Data sources' }).click();
    if (variant.credit) await expect(page.getByRole('dialog')).toContainText(variant.credit);
    await page.keyboard.press('Escape');

    const map = page.getByRole('region', { name: 'Map', exact: true });
    await expect(map.getByRole('button', { name: /^Day 1, stop 1:/ })).toBeVisible();
    // The demo stops did not come from Google, so OpenStreetMap may stand in, and says so.
    const standIn = map.getByText(/This is OpenStreetMap instead/);
    await expect(standIn).toHaveCount(variant.map === 'google' ? 1 : 0);

    await openView(page, 'Chat');
    const notice = page.getByText('The assistant needs a language model');
    if (variant.planning) {
      await expect(notice).toHaveCount(0);
      await ask(page, 'What will the weather be like?');
      await expect(page.getByRole('listitem', { name: 'Cicerone' })).toBeVisible();
    } else {
      await expect(notice).toBeVisible();
    }

    await page.goto('/plan');
    await expect(page.getByRole('button', { name: 'Plan my trip' })).toBeEnabled({
      enabled: variant.planning,
    });
  });
}
