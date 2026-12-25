import { expect, test } from './support/fixtures.ts';

test('the account menu says where trips are kept', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Account' }).click();
  const menu = page.getByRole('dialog', { name: 'Account' });
  await expect(menu.getByText('Trips are saved in this browser')).toBeVisible();
  await menu.getByRole('link', { name: 'Your travel profile' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Your travel profile' })).toBeVisible();
});
