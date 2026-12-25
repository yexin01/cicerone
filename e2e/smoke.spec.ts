import { expect, test } from '@playwright/test';

test('serves the app on deep routes without CSP errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('/some/deep/route'); // SPA fallback
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();

  await page.goto('/trips');
  await expect(page.getByRole('heading', { level: 1, name: 'My trips' })).toBeVisible();
  await expect(page).toHaveTitle('My trips | Cicerone');

  expect(errors).toEqual([]);
});

test('unknown API paths are JSON 404s, not index.html', async ({ request }) => {
  const res = await request.get('/api/nope');
  expect(res.status()).toBe(404);
  expect(res.headers()['content-type']).toContain('application/json');
});

test('nothing scrolls sideways at 320 px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  for (const path of ['/', '/plan', '/trips', '/profile']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Demo mode' })).toBeVisible();
    const overflows = await page.evaluate(
      'document.documentElement.scrollWidth > document.documentElement.clientWidth',
    );
    expect(overflows, `${path} scrolls sideways`).toBe(false);
  }
});
