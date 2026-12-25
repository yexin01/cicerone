/** Installable app: the manifest, the offline shell, and nothing from the API kept in a cache. */
import { expect, test } from './support/fixtures.ts';

test.use({ serviceWorkers: 'allow' });

test('can be installed and takes links shared from other apps', async ({ request }) => {
  const res = await request.get('/manifest.webmanifest');
  expect(res.headers()['content-type']).toContain('manifest+json');
  const manifest = (await res.json()) as { share_target: { action: string }; icons: { src: string }[] };
  expect(manifest.share_target.action).toBe('/import');
  for (const icon of manifest.icons) expect((await request.get(icon.src)).ok(), icon.src).toBe(true);
});

test('asks a browser to check for a new version before using what it has', async ({ request }) => {
  // A cached start page from before a deployment names files that no longer exist: a blank page.
  for (const path of ['/', '/index.html', '/trips', '/sw.js', '/manifest.webmanifest', '/theme.js']) {
    expect((await request.get(path)).headers()['cache-control'], path).toBe('no-cache');
  }
});

test('opens offline and keeps no answer of the API', async ({ page, context, expectProblem }) => {
  await page.goto('/');
  // expressions, not functions: the end-to-end files are typed without the browser's globals
  await page.evaluate('navigator.serviceWorker.ready.then(() => true)');
  const cached = await page.evaluate<string[]>(`(async () => {
    const urls = [];
    for (const name of await caches.keys()) {
      for (const request of await (await caches.open(name)).keys()) urls.push(request.url);
    }
    return urls;
  })()`);
  expect(cached.some((url) => url.includes('/index.html'))).toBe(true);
  expect(cached.filter((url) => new URL(url).pathname.startsWith('/api'))).toEqual([]);

  // the first visit is not yet controlled by the worker
  await page.reload();
  expectProblem(/ERR_INTERNET_DISCONNECTED/);
  await context.setOffline(true);
  await page.goto('/trips');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});
