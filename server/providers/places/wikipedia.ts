/**
 * A short description and one freely licensed photo for a place that OpenStreetMap links to
 * Wikipedia or Wikidata. Photos are served by Wikimedia directly and carry their author credit.
 */
import { z } from 'zod';
import { commonsFile, commonsImage, wikimediaImageCredit } from '../../../shared/links.ts';
import type { PlacePhoto } from '../../../shared/schemas.ts';
import { clip } from '../../lib/prompt.ts';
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
/** One of the few widths Wikimedia makes: it rounds any other up, and misreports the size then. */
const WIDTH = 960;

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

/** What the file of an image is called on Commons; undefined when it is not from there. */
function fileName(source: string | undefined): string | undefined {
  try {
    return decodeURIComponent(commonsFile(source) ?? '') || undefined;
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
  const file = fileName(page.originalimage?.source ?? page.thumbnail?.source);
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
  const large = commonsImage(image?.thumburl);
  const url = large ?? commonsImage(page.thumbnail?.source);
  if (!url) return info;

  const artist = plainText(image?.extmetadata?.Artist?.value ?? '');
  const license = plainText(image?.extmetadata?.LicenseShortName?.value ?? '');
  const credit = [artist ? clip(artist, 100) : 'Wikimedia Commons', license && `(${license})`]
    .filter(Boolean)
    .join(' ');
  const source = onHost(image?.descriptionurl, 'wikimedia.org')?.href ?? wikimediaImageCredit(url)?.url;
  info.photo = {
    url,
    widthPx: large ? image?.thumbwidth : page.thumbnail?.width,
    heightPx: large ? image?.thumbheight : page.thumbnail?.height,
    attributions: [{ name: credit, url: source }],
    source: 'wikimedia',
  };
  return info;
}
