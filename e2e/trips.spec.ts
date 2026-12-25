import { planTrip } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('a deleted trip can be brought back', async ({ page }) => {
  await planTrip(page);
  const name = await page.getByRole('heading', { level: 1 }).innerText();
  await page.goto('/trips');

  await page.getByRole('button', { name: `Delete ${name}` }).click();
  await expect(page.getByRole('link', { name })).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('link', { name })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('link', { name })).toBeVisible();
});

test('an unknown trip has a way forward', async ({ page }) => {
  await page.goto('/trip/no-such-trip');
  await expect(page.getByRole('heading', { level: 1, name: 'We could not find that trip' })).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'My trips' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'My trips' })).toBeVisible();
});
