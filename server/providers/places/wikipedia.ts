/**
 * A short description and one freely licensed photo for a place that OpenStreetMap links to
 * Wikipedia or Wikidata. Photos are served by Wikimedia directly and carry their author credit.
 */
import { z } from 'zod';
import { clip } from '../../lib/prompt.ts';
import type { PlacePhoto } from '../../../shared/schemas.ts';
import type { ProviderContext } from '../context.ts';
import { abortable, isAbortError } from './common.ts';
import { openData } from './openServices.ts';

export const WIKIPEDIA_ATTRIBUTION = 'Text from Wikipedia, CC BY-SA 4.0';

export interface WikipediaInfo {
  url?: string;
  extract?: string;
  blurb?: string;
  photo?: PlacePhoto;
}

const LANGUAGE = /^[a-z]{2,12}(-[a-z0-9]{1,12}){0,2}$/;
const WIDTH = 800;

const Summary = z.object({
  type: z.string().optional(),
  extract: z.string().min(1),
  thumbnail: z
    .object({ source: z.string(), width: z.number().optional(), height: z.number().optional() })
    .optional()
    .catch(undefined),
  originalimage: z.object({ source: z.string() }).optional().catch(undefined),
  content_urls: z
    .object({ desktop: z.object({ page: z.string() }) })
    .optional()
    .catch(undefined),
});

const Sitelinks = z.object({
  entities: z.record(
    z.string(),
    z.object({ sitelinks: z.record(z.string(), z.object({ title: z.string() })).optional() }),
  ),
});

const Metadata = z.object({ value: z.coerce.string() }).optional().catch(undefined);
const ImageInfo = z.object({
  query: z.object({
    pages: z.array(
      z.object({
        imageinfo: z
          .array(
            z.object({
              thumburl: z.string().optional(),
              thumbwidth: z.number().optional(),
              thumbheight: z.number().optional(),
              descriptionurl: z.string().optional(),
              extmetadata: z
                .object({ Artist: Metadata, LicenseShortName: Metadata })
                .optional()
                .catch(undefined),
            }),
          )
          .optional(),
      }),
    ),
  }),
});

interface Article {
  lang: string;
  title: string;
}

/** `en:Colosseum` or the `wikipedia:de=...` form. */
function taggedArticle(tags: Record<string, string>, language: string): Article | undefined {
  const own = tags[`wikipedia:${language}`];
  if (own) return { lang: language, title: own };
  const [lang, ...rest] = (tags.wikipedia ?? '').split(':');
  const title = rest.join(':').trim();
  return lang && title && LANGUAGE.test(lang) ? { lang, title } : undefined;
}

/** An https URL on exactly this host or one of its subdomains. */
function onHost(value: string | undefined, host: string): URL | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    const ours = url.hostname === host || url.hostname.endsWith(`.${host}`);
    return url.protocol === 'https:' && ours && !url.username ? url : undefined;
  } catch {
    return undefined;
  }
}

/** Only Commons files are free to reuse; files hosted by one Wikipedia often are not. */
function commonsFile(source: string | undefined): string | undefined {
  const url = onHost(source, 'upload.wikimedia.org');
  const parts = url?.pathname.split('/').filter(Boolean) ?? [];
  if (parts[0] !== 'wikipedia' || parts[1] !== 'commons') return undefined;
  const name = parts[2] === 'thumb' ? parts.at(-2) : parts.at(-1);
  try {
    return name ? decodeURIComponent(name) : undefined;
  } catch {
    return undefined;
  }
}

function plainText(html: string): string {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', '#39': "'" };
  return html
    .slice(0, 2000)
    .replace(/<[^<>]*>/g, ' ')
    .replace(/&(amp|lt|gt|quot|nbsp|#39);/g, (_, name: string) => entities[name] ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function firstSentence(text: string): string {
  const match = /^.{20,}?[.!?](?=\s+\p{Lu}|$)/u.exec(text);
  return clip(match?.[0] ?? text, 200);
}

/** Never fails, except when the caller gave up: the place is useful without its article. */
export async function wikipediaInfo(
  ctx: ProviderContext,
  tags: Record<string, string>,
  language: string,
  signal?: AbortSignal,
): Promise<WikipediaInfo> {
  const data = openData(ctx);
  // anything unreadable, such as the problem document of a missing page, is "nothing there"
  const get = <T>(url: string, schema: z.ZodType<T>): Promise<T | null> =>
    data.wikimedia.cached(url, signal, async () => {
      const body = await data.getJson(url, {
        signal,
        timeoutMs: 5000,
        okStatuses: [404],
        label: 'wikimedia',
      });
      return schema.safeParse(body).data ?? null;
    });

  const orNothing = <T>(work: Promise<T>): Promise<T | undefined> =>
    abortable(work, signal).catch((err: unknown) => {
      if (isAbortError(err) || signal?.aborted) throw err;
      ctx.logger.debug('no Wikipedia data', { error: err });
      return undefined;
    });

  let article = taggedArticle(tags, language);
  const item = /^Q\d{1,12}$/.exec(tags.wikidata ?? '')?.[0];
  if (item && article?.lang !== language) {
    const params = new URLSearchParams({
      action: 'wbgetentities',
      ids: item,
      props: 'sitelinks',
      format: 'json',
    });
    const found = await orNothing(get(`https://www.wikidata.org/w/api.php?${params.toString()}`, Sitelinks));
    const links = found?.entities[item]?.sitelinks;
    const own = links?.[`${language.replaceAll('-', '_')}wiki`]?.title;
    if (own) article = { lang: language, title: own };
    else if (!article && links?.enwiki) article = { lang: 'en', title: links.enwiki.title };
  }
  if (!article) return {};

  const title = encodeURIComponent(article.title.replaceAll(' ', '_'));
  const page = await orNothing(
    get(`https://${article.lang}.wikipedia.org/api/rest_v1/page/summary/${title}`, Summary),
  );
  if (!page || (page.type && page.type !== 'standard')) return {};

  const info: WikipediaInfo = {
    url: onHost(page.content_urls?.desktop.page, 'wikipedia.org')?.href,
    extract: clip(page.extract, 600),
    blurb: firstSentence(page.extract),
  };
  const file = commonsFile(page.originalimage?.source ?? page.thumbnail?.source);
  const fallback = onHost(page.thumbnail?.source, 'upload.wikimedia.org');
  if (!file) return info;

  const params = new URLSearchParams({
    action: 'query',
    titles: `File:${file}`,
    prop: 'imageinfo',
    iiprop: 'url|extmetadata',
    iiurlwidth: String(WIDTH),
    format: 'json',
    formatversion: '2',
  });
  const answer = await orNothing(
    get(`https://commons.wikimedia.org/w/api.php?${params.toString()}`, ImageInfo),
  );
  const image = answer?.query.pages[0]?.imageinfo?.[0];
  const thumb = onHost(image?.thumburl, 'upload.wikimedia.org');
  const url = thumb ?? fallback;
  if (!url) return info;

  const artist = plainText(image?.extmetadata?.Artist?.value ?? '');
  const license = plainText(image?.extmetadata?.LicenseShortName?.value ?? '');
  const credit = [artist ? clip(artist, 100) : 'Wikimedia Commons', license && `(${license})`]
    .filter(Boolean)
    .join(' ');
  const source =
    onHost(image?.descriptionurl, 'wikimedia.org')?.href ??
    `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(file.replaceAll(' ', '_'))}`;
  info.photo = {
    url: url.href,
    widthPx: thumb ? image?.thumbwidth : page.thumbnail?.width,
    heightPx: thumb ? image?.thumbheight : page.thumbnail?.height,
    attributions: [{ name: credit, url: source }],
    source: 'wikimedia',
  };
  return info;
}
