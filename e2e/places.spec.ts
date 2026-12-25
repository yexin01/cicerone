import { firstStop, openView, planTrip, stopTitles } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('a place found nearby can be added to a day', async ({ page }) => {
  await planTrip(page);
  const before = await stopTitles(page);
  await openView(page, 'Explore');
  // A name nothing has: demo mode then makes up one such place close to the plan.
  await page.getByRole('textbox', { name: 'Search nearby' }).fill('Quokka Lantern');
  await page.getByRole('button', { name: 'Search', exact: true }).click();

  await page.getByRole('button', { name: 'Add to day 1: Quokka Lantern' }).click();
  await expect.poll(() => stopTitles(page)).toHaveLength(before.length + 1);
  expect(await stopTitles(page)).toContain('Quokka Lantern');
});

test('a stop opens its details', async ({ page }) => {
  await planTrip(page);
  const title = await firstStop(page);
  await page.getByRole('button', { name: title, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: title });
  await expect(dialog.getByRole('link', { name: /Open in Google Maps/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});
