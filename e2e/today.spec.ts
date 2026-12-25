import { planTrip } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('a trip under way has a Today page', async ({ page }) => {
  // Started yesterday (UTC): today is one of its three days in any destination.
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  await planTrip(page, { startDate: yesterday });
  await page.getByRole('link', { name: 'Today' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Now' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Next' })).toBeVisible();
});

test('a later trip counts down', async ({ page }) => {
  await planTrip(page);
  await page.goto(`${page.url()}/today`);
  await expect(page.getByText(/Your trip starts in \d+ days?/)).toBeVisible();
});
