import { movedDown, planTrip, stopList, stopTitles, stopWith } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('edits are saved and can be taken back', async ({ page }) => {
  await planTrip(page);
  const title = await stopWith(page, 'Lock');

  await page.getByRole('button', { name: `Lock ${title}`, exact: true }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: `Unlock ${title}`, exact: true })).toBeVisible();

  const before = await stopTitles(page);
  await page.getByRole('button', { name: `Remove ${title}`, exact: true }).click();
  await expect.poll(() => stopTitles(page)).toEqual(before.filter((other) => other !== title));
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await expect.poll(() => stopTitles(page)).toEqual(before);
});

test('one day can be shown on its own', async ({ page }) => {
  await planTrip(page);
  await page.getByRole('button', { name: 'Day 2', exact: true }).click();
  await expect(stopList(page, 2)).toBeVisible();
  await expect(stopList(page, 1)).toHaveCount(0);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('has undo in the plan itself', async ({ page }) => {
    await planTrip(page);
    const before = await stopTitles(page);
    const title = await stopWith(page, 'Move');
    await page.getByRole('button', { name: `Move ${title} down`, exact: true }).click();
    await expect.poll(() => stopTitles(page)).toEqual(movedDown(before, title));
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => stopTitles(page)).toEqual(before);
  });
});
