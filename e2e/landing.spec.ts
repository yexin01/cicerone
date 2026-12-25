import { planTrip } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('the start page leads back to a planned trip', async ({ page }) => {
  const trip = await planTrip(page);
  const name = await page.getByRole('heading', { level: 1 }).innerText();
  await page.goto('/');
  await page.getByRole('main').getByRole('link', { name }).click();
  await expect(page).toHaveURL(trip);
});
