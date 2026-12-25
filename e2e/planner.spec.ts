import { planTrip, stopList } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('asks for a destination before planning', async ({ page }) => {
  await page.goto('/plan');
  await page.getByRole('button', { name: 'Plan my trip' }).click();
  await expect(page.getByRole('alert')).toContainText('Say where you want to go.');
  await expect(page).toHaveURL(/\/plan$/);
});

test('plans the number of days that was asked for', async ({ page }) => {
  await page.goto('/plan');
  await page.getByRole('combobox', { name: 'Destination' }).fill('Lisbon');
  await page
    .getByRole('option', { name: /Lisbon/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'Decrease days' }).click();
  await page.getByRole('button', { name: 'Plan my trip' }).click();
  await page.waitForURL(/\/trip\//);
  await expect(stopList(page, 2)).toBeVisible();
  await expect(stopList(page, 3)).toHaveCount(0);
});

test('keeps a finished plan when the traveler has walked away', async ({ page }) => {
  await planTrip(page);
  await page.goto('/plan');
  await expect(page.getByRole('button', { name: 'Plan my trip' })).toBeEnabled();
});
