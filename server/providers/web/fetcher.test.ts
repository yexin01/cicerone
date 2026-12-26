import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMemoryCache } from '../../lib/cache.ts';
import { createHttp } from '../../lib/http.ts';
import { createLogger } from '../../lib/logger.ts';
import { testEnv } from '../../testing.ts';
import { WebFetchError, type Env } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { html, redirect, serve } from './__fixtures__/server.ts';
import { createPageFetcher, type PageFetcherOptions } from './fetcher.ts';
import { classify, listingHint } from './platforms.ts';
import { plainFromMarkdown } from './reader.ts';
import { HttpStatusError, type SafeClient, type SafeRequest } from './safeFetch.ts';
import { assertSafeUrl } from './urlGuard.ts';

const logger = createLogger({ level: 'silent' });
const fetchImpl = vi.fn<typeof fetch>();

function context(env: Partial<Env> = {}): ProviderContext {
  return {
    env: testEnv({ mock: false, ...env }),
    cache: createMemoryCache(),
    logger,
    http: createHttp({ userAgent: 'Cicerone/test', logger, fetchImpl }),
    now: () => new Date(),
  };
}

const fetcher = (options: PageFetcherOptions = {}, env: Partial<Env> = {}) =>
  createPageFetcher(context(env), options);

afterEach(() => {
  fetchImpl.mockReset();
});

/* A scripted network: each address answers as a fixture says. */

type Answer =
  | { body: string; type?: string }
  | { redirect: string }
  | { status: number }
  | { error: WebFetchError['code'] };

function scripted(answers: Record<string, Answer>) {
  const requested: string[] = [];
  const client: SafeClient = {
    check: (url) => assertSafeUrl(url),
    async get(url: URL, req: SafeRequest) {
      let at = url;
      for (let hop = 0; hop < 6; hop++) {
        // oEmbed requests carry the target in their query: match without it first
        const key = answers[at.href] ? at.href : `${at.origin}${at.pathname}`;
        requested.push(at.href);
        const answer = answers[key];
        if (!answer) throw new HttpStatusError(404);
        if ('status' in answer) throw new HttpStatusError(answer.status);
        if ('error' in answer) throw new WebFetchError(answer.error, 'scripted');
        if ('redirect' in answer) {
          at = assertSafeUrl(new URL(answer.redirect, at));
          if (req.stopAt?.(at)) return { kind: 'redirect', url: at };
          continue;
        }
        const type = answer.type ?? (req.accept === 'json' ? 'application/json' : 'text/html');
        return { kind: 'body', url: at, contentType: type, text: answer.body };
      }
      throw new WebFetchError('upstream', 'Too many redirects');
    },
  };
  return { client, requested };
}

const json = (value: unknown): Answer => ({ body: JSON.stringify(value) });
const read = (url: string, answers: Record<string, Answer>) => {
  const net = scripted(answers);
  return { net, page: fetcher({ client: net.client }).fetchPage(url) };
};

const LONG = `<p>${'A long enough article about food in Lisbon, with names and places. '.repeat(12)}</p>`;

describe('classify', () => {
  it.each([
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=2', 'youtube'],
    ['https://youtu.be/dQw4w9WgXcQ?si=x', 'youtube'],
    ['https://m.youtube.com/shorts/dQw4w9WgXcQ', 'youtube'],
    ['https://www.youtube.com/live/dQw4w9WgXcQ', 'youtube'],
    ['https://www.youtube.com/@channel', 'page'],
    ['https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ', 'page'],
    ['https://www.tiktok.com/@a.b/video/7123456789', 'tiktok'],
    ['https://vm.tiktok.com/ZMabc/', 'tiktok'],
    ['https://www.tiktok.com/t/ZTabc/', 'tiktok'],
    ['https://www.instagram.com/reel/abc/', 'login_wall'],
    ['https://fb.watch/abc/', 'login_wall'],
    ['https://www.threads.net/@a/post/b', 'login_wall'],
    ['https://x.com/someone/status/123', 'oembed'],
    ['https://www.reddit.com/r/rome/comments/abc/title/', 'oembed'],
    ['https://vimeo.com/123456', 'oembed'],
    ['https://maps.app.goo.gl/abc', 'maps'],
    ['https://www.google.com/maps/place/X', 'maps'],
    ['https://blog.example.com/instagram.com', 'page'],
  ])('%s is %s', (url, kind) => {
    expect(classify(new URL(url)).kind).toBe(kind);
  });
});

describe('platform handlers', () => {
  it('reads a YouTube video through oEmbed and keeps the video for the model', async () => {
    const { page, net } = read('https://youtu.be/dQw4w9WgXcQ?si=track', {
      'https://www.youtube.com/oembed': json({
        title: '48 hours in Tokyo',
        author_name: 'Nina',
        thumbnail_url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hq.jpg',
      }),
    });
    await expect(page).resolves.toMatchObject({
      via: 'oembed',
      siteName: 'YouTube',
      title: '48 hours in Tokyo',
      author: 'Nina',
      imageUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hq.jpg',
      videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    });
    const oembed = new URL(net.requested[0] ?? '');
    expect(oembed.searchParams.get('url')).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(oembed.searchParams.get('format')).toBe('json');
  });

  it('offers no video to watch when it is private, but does when only the preview failed', async () => {
    const gone = read('https://youtu.be/dQw4w9WgXcQ', {
      'https://www.youtube.com/oembed': { status: 401 },
    });
    await expect(gone.page).resolves.toMatchObject({ via: 'preview_only', videoUrl: undefined });
    const flaky = read('https://youtu.be/dQw4w9WgXcQ', {
      'https://www.youtube.com/oembed': { status: 503 },
    });
    await expect(flaky.page).resolves.toMatchObject({
      via: 'preview_only',
      videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    });
  });

  it('expands a TikTok short link and takes the caption from oEmbed', async () => {
    const { page, net } = read('https://vm.tiktok.com/ZMabc/', {
      'https://vm.tiktok.com/ZMabc/': { redirect: 'https://www.tiktok.com/@eats/video/712?_r=1' },
      'https://www.tiktok.com/oembed': json({ title: '3 ramen spots\nFuunji #tokyo', author_name: 'eats' }),
    });
    await expect(page).resolves.toMatchObject({
      via: 'oembed',
      siteName: 'TikTok',
      author: 'eats',
      text: '3 ramen spots\nFuunji #tokyo',
      url: 'https://www.tiktok.com/@eats/video/712',
    });
    // the video page itself is never downloaded
    expect(net.requested.some((u) => u.startsWith('https://www.tiktok.com/@'))).toBe(false);
  });

  it('gives up on a short link that leads somewhere else', async () => {
    const { page, net } = read('https://vm.tiktok.com/ZMabc/', {
      'https://vm.tiktok.com/ZMabc/': { redirect: 'https://evil.example.com/' },
    });
    await expect(page).resolves.toMatchObject({ via: 'preview_only', text: '' });
    expect(net.requested).toHaveLength(1);
  });

  it('reads the post text out of the X embed markup', async () => {
    const { page } = read('https://x.com/a/status/1', {
      'https://publish.x.com/oembed': json({
        author_name: 'Ana',
        html: '<blockquote><p>Go to Cervejaria Ramiro tonight</p>&mdash; Ana</blockquote><script src="x"></script>',
      }),
    });
    const result = await page;
    expect(result).toMatchObject({ via: 'oembed', siteName: 'X', title: 'Post by Ana' });
    expect(result.text).toContain('Cervejaria Ramiro');
    expect(result.text).not.toContain('<');
  });

  it('keeps only the public preview of a login-walled post', async () => {
    const { page } = read('https://www.instagram.com/p/abc/', {
      'https://www.instagram.com/p/abc/': {
        body: `<html><head><meta property="og:title" content="Instagram">
          <meta property="og:description" content="Sunset at Miradouro da Graça">
          <meta property="og:image" content="https://cdn.example.com/p.jpg"></head>
          <body><form>Log in ${LONG}</form></body></html>`,
      },
    });
    const result = await page;
    expect(result).toMatchObject({
      via: 'preview_only',
      siteName: 'Instagram',
      text: 'Sunset at Miradouro da Graça',
      imageUrl: 'https://cdn.example.com/p.jpg',
    });
    expect(result.title).toBeUndefined();
    expect(result.text).not.toContain('article about food');
  });

  it('asks for nothing behind a login redirect and tolerates a refusal', async () => {
    const wall = read('https://www.instagram.com/p/abc/', {
      'https://www.instagram.com/p/abc/': { redirect: '/accounts/login/?next=x' },
    });
    await expect(wall.page).resolves.toMatchObject({ via: 'preview_only', text: '' });
    expect(wall.net.requested).toHaveLength(1);
    const refused = read('https://www.facebook.com/x/posts/1', {});
    await expect(refused.page).resolves.toMatchObject({ via: 'preview_only', siteName: 'Facebook' });
  });

  it('follows a maps short link until Google names the place, without downloading the map', async () => {
    const { page, net } = read('https://maps.app.goo.gl/AbC123', {
      'https://maps.app.goo.gl/AbC123': {
        redirect:
          'https://consent.google.com/ml?continue=https%3A%2F%2Fwww.google.com%2Fmaps%2Fplace%2FPantheon%2F%4041.8986%2C12.4769%2C17z',
      },
    });
    await expect(page).resolves.toMatchObject({
      via: 'maps_url',
      mapsPlace: { name: 'Pantheon', location: { lat: 41.8986, lng: 12.4769 } },
    });
    expect(net.requested).toEqual(['https://maps.app.goo.gl/AbC123']);
  });

  it('reads an ordinary page behind a Google share link', async () => {
    const { page } = read('https://share.google/xyz', {
      'https://share.google/xyz': { redirect: 'https://www.google.com/share.google?q=xyz' },
      'https://www.google.com/share.google': { redirect: 'https://blog.example.com/post' },
      'https://blog.example.com/post': { body: `<title>Post</title>${LONG}` },
    });
    await expect(page).resolves.toMatchObject({ via: 'html', url: 'https://blog.example.com/post' });
  });

  it('decodes a full maps link without any request', async () => {
    const { page, net } = read('https://www.google.com/maps/search/?api=1&query=Trevi+Fountain', {});
    await expect(page).resolves.toMatchObject({ via: 'maps_url', mapsPlace: { name: 'Trevi Fountain' } });
    expect(net.requested).toEqual([]);
  });

  it('switches handler when a shortener leads to a video', async () => {
    const { page } = read('https://bit.ly/abc', {
      'https://bit.ly/abc': { redirect: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
      'https://www.youtube.com/oembed': json({ title: 'Video' }),
    });
    await expect(page).resolves.toMatchObject({ via: 'oembed', title: 'Video' });
  });

  it.each([403, 404])('takes the name from a listing address when the site answers %i', async (status) => {
    const url =
      'https://www.tripadvisor.com/Restaurant_Review-g187791-d1234567-Reviews-Da_Enzo_al_29-Rome_Lazio.html';
    const refused = read(url, { [url]: { status } });
    await expect(refused.page).resolves.toMatchObject({
      via: 'preview_only',
      siteName: 'Tripadvisor',
      title: 'Da Enzo al 29',
      text: 'Da Enzo al 29, Rome',
    });
  });

  it('takes the name from a listing address when the site asks whether we are human', async () => {
    const challenge = 'https://www.booking.com/hotel/it/hotel-artemide.en-gb.html';
    const bot = read(challenge, { [challenge]: { body: '<p>Verify you are human</p>' } });
    await expect(bot.page).resolves.toMatchObject({ via: 'preview_only', title: 'hotel artemide' });
  });

  it('knows only the listing patterns of the real domains', () => {
    expect(listingHint(new URL('https://notbooking.com/hotel/it/x.html'))).toBeUndefined();
    expect(listingHint(new URL('https://booking.com.evil.example/hotel/it/x.html'))).toBeUndefined();
    expect(listingHint(new URL('https://www.viator.com/tours/Rome/Vatican-Early/d511-2VAT'))).toMatchObject({
      name: 'Vatican Early',
      city: 'Rome',
    });
    expect(listingHint(new URL('https://www.getyourguide.com/rome-l33/arena-tour-t12/'))).toMatchObject({
      name: 'arena tour',
      city: 'rome',
    });
  });

  it('reads plain text as text, but never passes markup through under that name', async () => {
    const plain = read('https://files.example.com/list.txt', {
      'https://files.example.com/list.txt': { body: 'Pantheon\nTrevi', type: 'text/plain' },
    });
    await expect(plain.page).resolves.toMatchObject({ via: 'html', text: 'Pantheon\nTrevi' });
    const disguised = read('https://files.example.com/x', {
      'https://files.example.com/x': {
        body: '<!doctype html><p>Real <b>text</b></p><p hidden>no</p>',
        type: 'text/plain',
      },
    });
    await expect(disguised.page).resolves.toMatchObject({ text: 'Real text' });
  });
});

describe('hosted reader', () => {
  const thin = { 'https://app.example.com/guide': { body: '<div id="root"></div>' } };
  const reader = (content: string) =>
    Promise.resolve(Response.json({ code: 200, data: { title: 'Rendered', content } }));

  it('is not used without a key', async () => {
    const net = scripted(thin);
    const page = await fetcher({ client: net.client }).fetchPage('https://app.example.com/guide');
    expect(page).toMatchObject({ via: 'html', text: '' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('reads a JavaScript page with a key, and says it did', async () => {
    fetchImpl.mockImplementation(() =>
      reader(
        '# Guide\n\nTry [Ramiro](https://x.example.com/a) ![pic](https://x.example.com/p.png) **tonight**',
      ),
    );
    const net = scripted(thin);
    const page = await fetcher({ client: net.client }, { jinaApiKey: 'jina-key' }).fetchPage(
      'https://app.example.com/guide?utm_source=x',
    );
    expect(page).toMatchObject({ via: 'reader', title: 'Rendered', text: 'Guide\nTry Ramiro tonight' });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(new Request(url ?? '').url).toBe('https://r.jina.ai/');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ url: 'https://app.example.com/guide' }));
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer jina-key');
  });

  it('still says the link was sent when the reader fails', async () => {
    fetchImpl.mockImplementation(() => Promise.resolve(new Response('nope', { status: 500 })));
    const net = scripted(thin);
    const page = await fetcher({ client: net.client }, { jinaApiKey: 'k' }).fetchPage(
      'https://app.example.com/guide',
    );
    expect(page.via).toBe('reader');
  });

  it('is never used for a page that was not readable or a login wall', async () => {
    const net = scripted({
      'https://www.instagram.com/p/a/': { body: '<p></p>' },
      'https://down.example.com/': { status: 503 },
    });
    const web = fetcher({ client: net.client }, { jinaApiKey: 'k' });
    await web.fetchPage('https://www.instagram.com/p/a/');
    await expect(web.fetchPage('https://down.example.com/')).rejects.toMatchObject({ code: 'upstream' });
    await expect(web.fetchPage('http://127.0.0.1/')).rejects.toMatchObject({ code: 'blocked_url' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('strips addresses from markdown in linear time', () => {
    expect(plainFromMarkdown('[a](http://x) and https://y.example/z <http://w>')).toBe('a and    ');
    const started = performance.now();
    plainFromMarkdown('['.repeat(200_000));
    plainFromMarkdown('[a]('.repeat(50_000));
    plainFromMarkdown('!['.repeat(100_000));
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

/* Against a real socket ------------------------------------------------------------------------ */

let srv: Awaited<ReturnType<typeof serve>>;
let active = 0;
let peak = 0;

beforeAll(async () => {
  srv = await serve({
    '/post': html(`<title>Post</title>${LONG}`),
    '/moved': redirect('/post'),
    '/inward': redirect('http://169.254.169.254/'),
    '/gone': (_req, res) => {
      res.writeHead(410, { 'content-type': 'text/html' }).end();
    },
    '/slow': (_req, res) => {
      peak = Math.max(peak, ++active);
      setTimeout(() => {
        active--;
        res.writeHead(200, { 'content-type': 'text/html' }).end(LONG);
      }, 100);
    },
    '/stuck': () => {},
    '/late': (_req, res) => {
      setTimeout(() => res.writeHead(200, { 'content-type': 'text/html' }).end(LONG), 200);
    },
  });
});

afterAll(() => srv.close());

const local = (options: PageFetcherOptions = {}) => fetcher({ ...srv.net, ...options });
const hits = (path: string) => srv.hits.filter((r) => r.url?.startsWith(path)).length;

describe('createPageFetcher', () => {
  it('fetches, extracts and caches under the normalized address', async () => {
    const web = local();
    const first = await web.fetchPage(`${srv.base}/moved?utm_source=news#top`);
    expect(first).toMatchObject({ via: 'html', title: 'Post', url: `${srv.base}/post`, structured: [] });
    const before = srv.hits.length;
    first.text = 'changed by a caller';
    const second = await web.fetchPage(`${srv.base}/moved?fbclid=abc`);
    expect(second.text).toContain('article about food');
    expect(srv.hits.length).toBe(before);
  });

  it('remembers a failure for a while', async () => {
    const web = local();
    await expect(web.fetchPage(`${srv.base}/gone`)).rejects.toMatchObject({ code: 'not_found' });
    await expect(web.fetchPage(`${srv.base}/gone`)).rejects.toMatchObject({ code: 'not_found' });
    expect(hits('/gone')).toBe(1);
    await expect(web.fetchPage(`${srv.base}/inward`)).rejects.toMatchObject({ code: 'blocked_url' });
  });

  it('asks one host for at most two pages at a time', async () => {
    const web = local();
    await Promise.all([1, 2, 3, 4, 5].map((n) => web.fetchPage(`${srv.base}/slow?n=${n}`)));
    expect(peak).toBe(2);
  });

  it('counts waiting in line against the time budget without remembering it as a failure', async () => {
    const web = local({ timeoutMs: 400 });
    const stuck = [1, 2].map((n) => web.fetchPage(`${srv.base}/stuck?n=${n}`));
    // It gets a place only as the stuck ones give up, with too little of its own budget left for a
    // page that takes a while: a quick one could still slip through on a busy machine.
    const waiting = web.fetchPage(`${srv.base}/late?n=3`);
    await Promise.all(
      [...stuck, waiting].map((pending) => expect(pending).rejects.toMatchObject({ code: 'timeout' })),
    );
    await expect(web.fetchPage(`${srv.base}/late?n=3`)).resolves.toMatchObject({
      url: `${srv.base}/late?n=3`,
    });
  });

  it('reports a cancelled request as cancelled and remembers nothing', async () => {
    const web = local();
    const caller = new AbortController();
    const pending = web.fetchPage(`${srv.base}/stuck?n=9`, caller.signal);
    setTimeout(() => caller.abort(), 50);
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    await expect(web.fetchPage(`${srv.base}/post`, AbortSignal.abort())).rejects.toMatchObject({
      code: 'aborted',
    });
  });

  it('refuses unsafe addresses before touching the cache or the network', async () => {
    const web = fetcher();
    for (const url of [
      'http://localhost:3000/',
      'http://10.0.0.1/',
      'http://[::1]/',
      'http://u:p@example.com/',
    ]) {
      await expect(web.fetchPage(url), url).rejects.toMatchObject({ code: 'blocked_url' });
    }
    await expect(web.fetchPage('file:///etc/passwd')).rejects.toMatchObject({ code: 'unsupported' });
  });
});
