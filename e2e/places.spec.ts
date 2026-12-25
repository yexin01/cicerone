import { firstStop, openView, planTrip, stopTitles } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('a place found nearby can be added to a day', async ({ page }) => {
  await planTrip(page);
  const before = await stopTitles(page);
  await openView(page, 'Explore');
  await page.getByRole('textbox', { name: 'Search nearby' }).fill('coffee');
  await page.getByRole('button', { name: 'Search', exact: true }).click();

  const add = page.getByRole('button', { name: /^Add .+ to day 1$/ }).first();
  await add.click();
  await expect.poll(async () => (await stopTitles(page)).length).toBe(before.length + 1);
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
