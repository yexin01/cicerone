import { openView, planTrip, stopTitles } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('pins are named after their stops and open them', async ({ page }) => {
  await planTrip(page);
  const titles = await stopTitles(page);
  const map = page.getByRole('region', { name: 'Map', exact: true });

  const pin = map.getByRole('button', { name: /^Day 1, stop \d+: / }).first();
  await expect(pin).toBeVisible();
  const [, number = '', title = ''] =
    /stop (\d+): (.+)$/.exec((await pin.getAttribute('aria-label')) ?? '') ?? [];
  // The pin carries its stop's number and name.
  expect(titles[Number(number) - 1]).toBe(title);
  await pin.press('Enter');
  await map.getByRole('button', { name: 'Details' }).click();
  await expect(page.getByRole('dialog', { name: title })).toBeVisible();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('is its own view', async ({ page }) => {
    await planTrip(page);
    await openView(page, 'Map');
    await expect(page.getByRole('region', { name: 'Map', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Day 1, stop \d+:/ }).first()).toBeVisible();
  });
});
