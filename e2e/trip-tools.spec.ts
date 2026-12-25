import { openView, planTrip } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('a new budget shows in the header', async ({ page }) => {
  await planTrip(page);
  await page.getByRole('button', { name: /^Budget:/ }).click();
  await page.getByRole('textbox', { name: /^Trip budget/ }).fill('98765');
  await page.getByRole('button', { name: 'Save budget' }).click();
  await expect(page.getByRole('button', { name: /^Budget:/ })).toContainText('98,765');
});

test('health says how many stops are matched to a real place', async ({ page }) => {
  await planTrip(page);
  await openView(page, 'Health');
  await expect(page.getByText(/\d+ of \d+ stops matched to a real place/)).toBeVisible();
});

test('a day can be re-planned', async ({ page }) => {
  await planTrip(page);
  await page.getByRole('button', { name: 'Re-plan day 1' }).click();
  const dialog = page.getByRole('dialog', { name: 'Re-plan day 1' });
  await dialog.getByRole('textbox', { name: 'What should change?' }).fill('Slower mornings');
  await dialog.getByRole('button', { name: 'Re-plan', exact: true }).click();
  await expect(dialog.getByText('Plan updated')).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toHaveCount(0);
});
