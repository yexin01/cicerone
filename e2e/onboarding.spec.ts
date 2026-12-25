import { ask, planTrip } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('a preference is remembered only after a yes', async ({ page }) => {
  await planTrip(page);
  await ask(page, 'I am vegetarian');
  const remember = page.getByRole('button', { name: /^Remember: .*vegetarian/i });
  await expect(remember).toBeVisible();
  await remember.click();
  await expect(remember).toHaveCount(0);

  await page.goto('/profile');
  await expect(page.getByRole('button', { name: /^Forget: .*vegetarian/i })).toBeVisible();
});
