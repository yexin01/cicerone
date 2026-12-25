/**
 * Sites that need more than "download and read": oEmbed for videos and posts, public previews only
 * for login-walled networks, and names taken from listing addresses when a site refuses bots.
 */
import { z } from 'zod';
import { clip } from '../../lib/prompt.ts';
import { WebFetchError, type ScrapedPage } from '../../types.ts';
import { extractPage, MAX_PAGE_TEXT } from './extract.ts';
import { isGoogleMapsUrl } from './mapsUrl.ts';
import { HttpStatusError, type SafeClient } from './safeFetch.ts';
import { cleanText, oneLine } from './text.ts';
import { hostOf, publicHttpUrl } from './urlGuard.ts';

export interface Loaded {
  page: ScrapedPage;
  /** Seconds the result may be cached. */
  ttl: number;
}

export interface FetchContext {
  client: SafeClient;
  signal?: AbortSignal;
  deadline: AbortSignal;
}

export const PAGE_TTL = 24 * 60 * 60;
export const FAILURE_TTL = 10 * 60;

interface OEmbedService {
  siteName: string;
  endpoint: string;
}

export type Target =
  | { kind: 'maps' }
  | { kind: 'youtube'; videoId: string }
  | { kind: 'tiktok'; short: boolean }
  | ({ kind: 'oembed' } & OEmbedService)
  | { kind: 'login_wall'; siteName: string }
  | { kind: 'page' };

const TIKTOK_POST = /^\/@[^/]+\/(?:video|photo)\/\d+/;
const LOGIN_WALLS: readonly [host: RegExp, siteName: string][] = [
  [/(?:^|\.)instagram\.com$/, 'Instagram'],
  [/(?:^|\.)(?:facebook\.com|fb\.com|fb\.watch)$/, 'Facebook'],
  [/(?:^|\.)threads\.(?:net|com)$/, 'Threads'],
  [/(?:^|\.)linkedin\.com$/, 'LinkedIn'],
];

function youtubeId(host: string, url: URL): string | undefined {
  const path = url.pathname.split('/').filter(Boolean);
  let id: string | null | undefined;
  if (host === 'youtu.be') id = path[0];
  else if (path[0] === 'watch') id = url.searchParams.get('v');
  else if (['shorts', 'live', 'embed', 'v'].includes(path[0] ?? '')) id = path[1];
  return id && /^[\w-]{11}$/.test(id) ? id : undefined;
}

export function classify(url: URL): Target {
  if (isGoogleMapsUrl(url.href)) return { kind: 'maps' };
  const host = hostOf(url).replace(/^(?:www|m|mobile|old)\./, '');

  if (['youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'youtu.be'].includes(host)) {
    const videoId = youtubeId(host, url);
    return videoId ? { kind: 'youtube', videoId } : { kind: 'page' };
  }
  if (['tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'].includes(host)) {
    if (TIKTOK_POST.test(url.pathname)) return { kind: 'tiktok', short: false };
    const short = host !== 'tiktok.com' || url.pathname.startsWith('/t/');
    return short ? { kind: 'tiktok', short } : { kind: 'page' };
  }
  if ((host === 'x.com' || host === 'twitter.com') && /^\/\w+\/status\/\d+/.test(url.pathname)) {
    return { kind: 'oembed', siteName: 'X', endpoint: 'https://publish.x.com/oembed' };
  }
  if (host === 'redd.it' || (host === 'reddit.com' && url.pathname.includes('/comments/'))) {
    return { kind: 'oembed', siteName: 'Reddit', endpoint: 'https://www.reddit.com/oembed' };
  }
  if (host === 'vimeo.com' && /^\/\d+/.test(url.pathname)) {
    return { kind: 'oembed', siteName: 'Vimeo', endpoint: 'https://vimeo.com/api/oembed.json' };
  }
  const wall = LOGIN_WALLS.find(([pattern]) => pattern.test(host));
  return wall ? { kind: 'login_wall', siteName: wall[1] } : { kind: 'page' };
}

/** What is known about a link whose content could not be read. */
export function previewOnly(url: string, fields: Partial<ScrapedPage> = {}): ScrapedPage {
  return { url, text: '', structured: [], ...fields, via: 'preview_only' };
}

/** Only our own cancellation and unsafe addresses are fatal for a best-effort preview. */
function unlessUnreadable(err: unknown): void {
  if (!(err instanceof WebFetchError) || err.code === 'blocked_url') throw err;
}

/* oEmbed ---------------------------------------------------------------------------------------- */

const OEmbedSchema = z.object({
  title: z.string().optional(),
  author_name: z.string().optional(),
  thumbnail_url: z.string().optional(),
  description: z.string().optional(),
  html: z.string().optional(),
});

async function oembed(ctx: FetchContext, endpoint: string, target: string) {
  const request = new URL(endpoint);
  request.searchParams.set('url', target);
  request.searchParams.set('format', 'json');
  const res = await ctx.client.get(request, { accept: 'json', signal: ctx.signal, deadline: ctx.deadline });
  let json: unknown;
  try {
    json = res.kind === 'body' && res.text.length <= 256_000 ? JSON.parse(res.text) : undefined;
  } catch {
    json = undefined;
  }
  const parsed = OEmbedSchema.safeParse(json);
  if (!parsed.success) throw new WebFetchError('upstream', 'The preview service sent an unreadable answer');
  return parsed.data;
}

export async function loadYouTube(videoId: string, ctx: FetchContext): Promise<Loaded> {
  const watch = `https://www.youtube.com/watch?v=${videoId}`;
  try {
    const data = await oembed(ctx, 'https://www.youtube.com/oembed', watch);
    const title = oneLine(data.title, 300);
    const author = oneLine(data.author_name, 120);
    return {
      ttl: PAGE_TTL,
      page: {
        url: watch,
        title,
        author,
        siteName: 'YouTube',
        imageUrl: publicHttpUrl(data.thumbnail_url),
        text: [title, author && `Video by ${author}`].filter(Boolean).join('\n'),
        structured: [],
        via: 'oembed',
        videoUrl: watch,
      },
    };
  } catch (err) {
    unlessUnreadable(err);
    // a 4xx means private or removed: nobody can watch it
    const gone = err instanceof HttpStatusError && err.status >= 400 && err.status < 500;
    return {
      ttl: FAILURE_TTL,
      page: previewOnly(watch, { siteName: 'YouTube', videoUrl: gone ? undefined : watch }),
    };
  }
}

export async function loadTikTok(url: URL, short: boolean, ctx: FetchContext): Promise<Loaded> {
  try {
    let post = url;
    if (short) {
      const res = await ctx.client.get(url, {
        accept: 'page',
        signal: ctx.signal,
        deadline: ctx.deadline,
        stopAt: (next) => !/(?:^|\.)tiktok\.com$/.test(hostOf(next)) || TIKTOK_POST.test(next.pathname),
      });
      if (res.kind !== 'redirect' || !TIKTOK_POST.test(res.url.pathname)) {
        return { ttl: FAILURE_TTL, page: previewOnly(url.href, { siteName: 'TikTok' }) };
      }
      post = res.url;
    }
    const target = `https://www.tiktok.com${post.pathname}`;
    const data = await oembed(ctx, 'https://www.tiktok.com/oembed', target);
    // the title of a TikTok preview is the caption
    const caption = clip(cleanText(data.title ?? ''), 4000);
    return {
      ttl: PAGE_TTL,
      page: {
        url: target,
        title: oneLine(caption, 200),
        author: oneLine(data.author_name, 120),
        siteName: 'TikTok',
        imageUrl: publicHttpUrl(data.thumbnail_url),
        text: caption,
        structured: [],
        via: 'oembed',
      },
    };
  } catch (err) {
    unlessUnreadable(err);
    return { ttl: FAILURE_TTL, page: previewOnly(url.href, { siteName: 'TikTok' }) };
  }
}

export async function loadOEmbed(url: URL, service: OEmbedService, ctx: FetchContext): Promise<Loaded> {
  const { siteName, endpoint } = service;
  try {
    const data = await oembed(ctx, endpoint, url.href);
    const author = oneLine(data.author_name, 120);
    // some services put the post itself in the embed markup
    const embedded = data.html && !data.title ? extractPage(data.html, url.href).text : undefined;
    const body = [data.title, data.description, embedded].filter(Boolean).join('\n');
    return {
      ttl: PAGE_TTL,
      page: {
        url: url.href,
        title: oneLine(data.title, 300) ?? (author ? `Post by ${author}` : undefined),
        author,
        siteName,
        imageUrl: publicHttpUrl(data.thumbnail_url),
        text: clip(cleanText(clip(body, MAX_PAGE_TEXT * 2)), MAX_PAGE_TEXT),
        structured: [],
        via: 'oembed',
      },
    };
  } catch (err) {
    unlessUnreadable(err);
    return { ttl: FAILURE_TTL, page: previewOnly(url.href, { siteName }) };
  }
}

/** Login-walled networks: the public link preview, never the content behind the wall. */
export async function loadLoginWall(url: URL, siteName: string, ctx: FetchContext): Promise<Loaded> {
  try {
    const res = await ctx.client.get(url, {
      accept: 'page',
      signal: ctx.signal,
      deadline: ctx.deadline,
      stopAt: (next) => /login|signin|checkpoint/i.test(next.pathname),
    });
    if (res.kind === 'body') {
      const { title, description, imageUrl, author } = extractPage(res.text, res.url.href);
      const meaningful = title && title.toLowerCase() !== siteName.toLowerCase() ? title : undefined;
      const text = [meaningful, description].filter(Boolean).join('\n');
      return {
        ttl: text ? PAGE_TTL : FAILURE_TTL,
        page: previewOnly(url.href, {
          siteName,
          title: meaningful,
          description,
          imageUrl,
          author,
          text,
        }),
      };
    }
  } catch (err) {
    unlessUnreadable(err);
  }
  return { ttl: FAILURE_TTL, page: previewOnly(url.href, { siteName }) };
}

/* Listing addresses ----------------------------------------------------------------------------- */

interface ListingHint {
  siteName: string;
  name: string;
  city?: string;
}

function slugWords(slug: string): string {
  let decoded = slug;
  try {
    decoded = decodeURIComponent(slug);
  } catch {
    // keep the raw slug
  }
  return decoded.replace(/[-_+]+/g, ' ').trim();
}

/** Booking sites refuse bots, but their addresses name the place. No request is made. */
export function listingHint(url: URL): ListingHint | undefined {
  const host = hostOf(url).replace(/^www\./, '');
  const path = url.pathname.slice(0, 500);
  const hint = (siteName: string, name: string | undefined, city?: string): ListingHint | undefined =>
    name
      ? {
          siteName,
          name: oneLine(slugWords(name), 120) ?? '',
          city: city ? oneLine(slugWords(city), 80) : undefined,
        }
      : undefined;
  let m: RegExpExecArray | null;
  if (/(?:^|\.)booking\.com$/.test(host)) {
    m = /^\/hotel\/[a-z]{2}\/([^./]+)/.exec(path);
    return hint('Booking.com', m?.[1]);
  }
  if (/(?:^|\.)tripadvisor\.[a-z.]{2,8}$/.test(host)) {
    m = /_Review-g\d+-d\d+-Reviews-(?:or\d+-)?([^-]+)-([^._]+)[^.]*\.html/.exec(path);
    return hint('Tripadvisor', m?.[1], m?.[2]);
  }
  if (/(?:^|\.)getyourguide\.[a-z.]{2,8}$/.test(host)) {
    m = /\/([a-z0-9-]{1,80}?)-l\d+\/([a-z0-9-]{1,160}?)-t\d+/.exec(path);
    return hint('GetYourGuide', m?.[2], m?.[1]);
  }
  if (/(?:^|\.)viator\.com$/.test(host)) {
    m = /\/tours\/([^/]+)\/([^/]+)\/d\d+-\w+/.exec(path);
    return hint('Viator', m?.[2], m?.[1]);
  }
  return undefined;
}

export function listingPage(url: URL, hint: ListingHint): ScrapedPage {
  return previewOnly(url.href, {
    siteName: hint.siteName,
    title: hint.name,
    text: [hint.name, hint.city].filter(Boolean).join(', '),
  });
}
