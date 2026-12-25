import { stopList } from './support/app.ts';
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
  // Hold the answer back long enough to leave before it arrives.
  await page.route('**/api/trips/generate', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  await page.goto('/plan');
  await page.getByRole('combobox', { name: 'Destination' }).fill('Rome');
  await page.getByRole('option', { name: /Rome/ }).first().click();
  await page.getByRole('button', { name: 'Plan my trip' }).click();
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'My trips' }).click();

  await expect(page.getByText('Your trip is ready')).toBeVisible();
  await expect(page).toHaveURL(/\/trips$/);
  await expect(page.getByRole('list', { name: 'Your trips' }).getByRole('listitem')).toHaveCount(1);
});
