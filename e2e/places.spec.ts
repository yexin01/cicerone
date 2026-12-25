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

test('the destination box works from the keyboard and takes a Google Maps link', async ({ page }) => {
  await page.goto('/plan');
  const box = page.getByRole('combobox', { name: 'Destination' });
  await box.pressSequentially('Rom');
  await expect(page.getByRole('option', { name: /^Rome/ })).toBeVisible();
  await box.press('ArrowDown');
  await box.press('Enter');
  await expect(box).toHaveValue('Rome');
  await expect(box).toHaveAttribute('aria-expanded', 'false');

  await box.fill('https://www.google.com/maps/place/Colosseum/@41.89,12.49,17z/data=!3d41.8902!4d12.4922');
  await expect(box).toHaveValue('Colosseum');
  await expect(box).toHaveAccessibleDescription(/^Picked from your Google Maps link/);

  // the pick is offered again next time, from this device alone
  // the planner brings its draft back, so the box has to be emptied first
  await page.reload();
  const again = page.getByRole('combobox', { name: 'Destination' });
  await expect(again).toHaveValue('Colosseum');
  await again.fill('');
  await again.click();
  await expect(page.getByRole('option', { name: /^Colosseum/ })).toBeVisible();
  await page.getByRole('option', { name: 'Clear recent searches' }).click();
  await expect(page.getByRole('listbox', { name: 'Destination suggestions' })).toBeHidden();
});

test('closing the details returns focus to the stop', async ({ page }) => {
  await planTrip(page);
  const title = await firstStop(page);
  const opener = page.getByRole('button', { name: title, exact: true });
  await opener.press('Enter');
  const dialog = page.getByRole('dialog', { name: title });
  await expect(dialog.getByRole('region', { name: 'In your plan' })).toBeVisible();
  await expect(dialog.getByRole('link', { name: /^Directions/ })).toHaveAttribute(
    'href',
    /google\.com\/maps\/dir\//,
  );
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(opener).toBeFocused();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('a quick search leads to details and into another day', async ({ page }) => {
    await planTrip(page);
    const before = await stopTitles(page, 2);
    await openView(page, 'Explore');
    await page.getByRole('button', { name: 'Coffee', exact: true }).click();
    const results = page.getByRole('list', { name: 'Search results' });
    const details = results.getByRole('button', { name: /^Details for / }).first();
    const name = ((await details.getAttribute('aria-label')) ?? '').replace('Details for ', '');
    await details.click();
    const dialog = page.getByRole('dialog', { name });
    await dialog.getByRole('button', { name: 'Add to day' }).click();
    await page.getByRole('menuitem', { name: /^Day 2/ }).click();
    await expect(page.getByText('Added to day 2')).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();

    await openView(page, 'Plan');
    await expect.poll(() => stopTitles(page, 2)).toHaveLength(before.length + 1);
    expect(await stopTitles(page, 2)).toContain(name);
  });
});
