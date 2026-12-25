import { encodeSharePayload } from '../shared/share.ts';
import { sampleItinerary } from '../src/test/msw/fixtures.ts';
import { planTrip, shareLink, stopTitles } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('a calendar file and a trip file can be downloaded, and the plan printed', async ({ page }) => {
  await planTrip(page);
  for (const [item, ending] of [
    ['Calendar (.ics)', /\.ics$/],
    ['Trip file (.json)', /\.json$/],
  ] as const) {
    await page.getByRole('button', { name: 'Export' }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: item }).click();
    expect((await download).suggestedFilename()).toMatch(ending);
  }
  await page.getByRole('button', { name: 'Export' }).click();
  await page.getByRole('menuitem', { name: 'Print or save as PDF' }).click();
  await expect(page.getByRole('region', { name: 'Day 1' })).toBeVisible();
});

test('the link leaves the trip behind it untouched', async ({ page }) => {
  await planTrip(page);
  const before = await stopTitles(page);
  await page.goto(await shareLink(page));
  await expect.poll(() => stopTitles(page)).toEqual(before);
  await page.goto('/trips');
  await expect(page.getByRole('list', { name: 'Your trips' }).getByRole('listitem')).toHaveCount(1);
});

test('a broken link says so', async ({ page }) => {
  await page.goto('/s#1.broken');
  await expect(page.getByRole('heading', { level: 1, name: 'This link does not open a trip' })).toBeVisible();
});

test('a visitor whose places cannot be checked still sees the trip', async ({ page, expectProblem }) => {
  // What a deployment with accounts answers a signed-out visitor.
  let asked = 0;
  await page.route('**/api/trips/verify', (route) => {
    asked += 1;
    return route.fulfill({
      status: 401,
      json: { error: { code: 'unauthorized', message: 'Sign in to check places.', retryable: false } },
    });
  });
  expectProblem(/status of 401/);

  // An upcoming trip nobody has verified, so opening it asks for a check.
  const trip = sampleItinerary();
  const soon = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  const days = trip.days.map((day, i) => ({
    ...day,
    date: new Date(soon.getTime() + i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
  }));
  await page.goto(`/s#${encodeSharePayload({ ...trip, startDate: days[0]?.date, days })}`);

  await expect(page.getByRole('heading', { level: 1, name: 'Two days in Florence' })).toBeVisible();
  await expect.poll(() => asked).toBeGreaterThan(0);
  await expect.poll(() => stopTitles(page)).toEqual(['Duomo', 'Trattoria Mario', 'Uffizi']);
  await expect(page.getByRole('alert')).toHaveCount(0);
});
