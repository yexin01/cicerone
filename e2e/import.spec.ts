import { openView, planTrip } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('places from a note can be saved to the trip', async ({ page }) => {
  await planTrip(page);
  await openView(page, 'Inbox');
  await page
    .getByRole('textbox', { name: 'Paste a link or some notes' })
    .fill('- Trattoria Da Enzo\n- Giardino degli Aranci');
  await page.getByRole('button', { name: 'Read it' }).click();
  await page.getByRole('button', { name: 'Save to wishlist' }).click();
  const saved = page.getByRole('region', { name: 'Saved for this trip' });
  await expect(saved.getByRole('listitem')).not.toHaveCount(0);
});

test('shared text is read on arrival', async ({ page }) => {
  await page.goto('/import?text=-%20Trattoria%20Da%20Enzo');
  await expect(page.getByRole('region', { name: 'What was found' })).toBeVisible();
});
