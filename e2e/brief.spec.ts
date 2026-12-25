import { openView, planTrip } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

test('the briefing keeps live updates apart, with their sources', async ({ page }) => {
  await planTrip(page);
  await openView(page, 'Brief');
  const live = page.getByRole('region', { name: 'Live updates' });
  await expect(live).toBeVisible();
  await expect(live.getByRole('link').first()).toHaveAttribute('rel', /noopener/);
});
