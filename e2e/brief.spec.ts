import { openView, planTrip } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('the briefing keeps live updates apart, with their sources', async ({ page }) => {
  await planTrip(page);
  await openView(page, 'Brief');
  const live = page.getByRole('region', { name: 'Live updates' });
  await expect(live).toBeVisible();
  await expect(live.getByRole('link').first()).toHaveAttribute('rel', /noopener/);
});

test('the packing list is kept, and nothing live is stored', async ({ page }) => {
  await planTrip(page);
  await openView(page, 'Brief');
  const live = page.getByRole('region', { name: 'Live updates' });
  await expect(live.getByRole('link').first()).toBeVisible();

  const list = page.getByRole('list', { name: 'Packing list' });
  const first = list.getByRole('checkbox').first();
  await first.click();
  await expect(first).toBeChecked();
  await page.getByRole('textbox', { name: 'Add to the packing list' }).fill('Travel adapter for the kettle');
  await page.keyboard.press('Enter');
  await expect(list.getByText('Travel adapter for the kettle')).toBeVisible();

  // What the live block said is nowhere in the browser's own storage.
  const paragraph = (await live.locator('p').first().innerText()).slice(0, 60);
  const stored = await page.evaluate(() => Object.values({ ...localStorage }).join('\n'));
  expect(stored).not.toContain(paragraph);

  await page.reload();
  await openView(page, 'Brief');
  await expect(list.getByRole('checkbox').first()).toBeChecked();
  await expect(list.getByText('Travel adapter for the kettle')).toBeVisible();
});
