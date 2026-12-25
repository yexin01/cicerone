import { planTrip, shareLink } from './support/app.ts';
import { expect, test } from './support/fixtures.ts';

// The fixtures fail on any policy violation; this walks every route of the production build.
test('every route works under the content security policy', async ({ page }) => {
  const response = await page.goto('/');
  expect(response?.headers()['content-security-policy']).toContain("default-src 'self'");

  const trip = await planTrip(page);
  const link = await shareLink(page);
  const routes = ['/', '/plan', '/trips', '/profile', '/import', '/shared/none', '/no/such/page'];
  for (const path of [...routes, trip, `${trip}/today`, `${trip}/print`, link]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  }
});
