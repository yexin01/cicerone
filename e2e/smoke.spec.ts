import { expect, test } from '@playwright/test';

test('serves the app on a deep route without CSP errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto('/some/deep/route'); // SPA fallback
  await expect(page.getByRole('heading', { name: 'Cicerone' })).toBeVisible();
  expect(errors.filter((e) => e.includes('Content Security Policy'))).toEqual([]);
});

test('unknown API paths are JSON 404s, not index.html', async ({ request }) => {
  const res = await request.get('/api/nope');
  expect(res.status()).toBe(404);
  expect(res.headers()['content-type']).toContain('application/json');
});
