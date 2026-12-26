/** Installable app: the manifest, the offline shell, updates, and nothing from the API kept in a cache. */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from './support/fixtures.ts';

test.use({ serviceWorkers: 'allow' });

test('can be installed and takes links shared from other apps', async ({ request }) => {
  const res = await request.get('/manifest.webmanifest');
  expect(res.headers()['content-type']).toContain('manifest+json');
  const manifest = (await res.json()) as { share_target: { action: string }; icons: { src: string }[] };
  expect(manifest.share_target.action).toBe('/import');
  for (const icon of manifest.icons) expect((await request.get(icon.src)).ok(), icon.src).toBe(true);
});

test('lets a new deployment be seen at once', async ({ request }) => {
  // left to guess, a browser may reuse a page whose scripts the server no longer has
  for (const path of ['/', '/index.html', '/sw.js', '/manifest.webmanifest', '/theme.js', '/trips']) {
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

/** The app at an address of its own, where a deployment can replace the page while it is open. */
async function deployment(origin: string) {
  let release = 1;
  const server = createServer((req, res) => {
    void (async () => {
      const upstream = await fetch(new URL(req.url ?? '/', origin));
      const type = upstream.headers.get('content-type') ?? '';
      let body = Buffer.from(await upstream.arrayBuffer());
      if (type.includes('html')) {
        body = Buffer.from(
          body.toString().replace('<head>', `<head><meta name="release" content="${release}">`),
        );
      } else if (req.url === '/sw.js') {
        const revised = body.toString().replace(/(url:"index\.html",revision:")/, `$1${release}-`);
        body = Buffer.from(revised);
      }
      res.writeHead(upstream.status, { 'content-type': type, 'cache-control': 'no-cache' }).end(body);
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    release: () => void release++,
    close: () => server.close(),
  };
}

test('offers a new version and shows it when asked', async ({ browser, baseURL }) => {
  const site = await deployment(baseURL!);
  const context = await browser.newContext({ serviceWorkers: 'allow' });
  await context.addInitScript(
    `localStorage.setItem('cicerone.onboarding.v1', '{"audience":"returning","reviewNote":"done"}');`,
  );
  const page = await context.newPage();
  const shown = () => page.locator('meta[name="release"]').getAttribute('content');
  try {
    await page.goto(site.url);
    await page.evaluate('navigator.serviceWorker.ready.then(() => true)');
    await page.reload();
    const notice = page.getByText('A new version of Cicerone is ready');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(notice).toBeHidden();

    site.release();
    await page.evaluate('navigator.serviceWorker.getRegistration().then((r) => r.update()).then(() => true)');
    await expect(notice).toBeVisible();
    // a plain reload is answered by the worker in charge, with the old page
    await page.reload();
    expect(await shown()).toBe('1');

    await expect(notice).toBeVisible();
    await page.getByRole('button', { name: 'Reload', exact: true }).click();
    await expect.poll(shown).toBe('2');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(notice).toBeHidden();
  } finally {
    await context.close();
    site.close();
  }
});
