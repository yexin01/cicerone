import { expect, test } from './support/fixtures.ts';

test('travel style is kept and used for the next plan', async ({ page }) => {
  await page.goto('/profile');
  await page.getByRole('radio', { name: 'Relaxed' }).click();
  await page.getByRole('button', { name: 'Art & Museums' }).click();
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Relaxed' })).toBeChecked();

  await page.goto('/plan');
  await expect(page.getByRole('radio', { name: 'Relaxed' })).toBeChecked();
  await expect(page.getByRole('button', { name: 'Art & Museums' })).toHaveAttribute('aria-pressed', 'true');
});
