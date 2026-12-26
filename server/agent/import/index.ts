/**
 * "Start from anywhere": links, notes, files and screenshots become wishlist places (confirmations
 * are in `booking.ts`). Whatever code can read is read by code; the rest goes through one
 * quarantined model call whose answer is checked. Everything imported is untrusted.
 */
import type {
  ImportImageRequest,
  ImportResponse,
  ImportTextRequest,
  ImportUrlRequest,
} from '../../../shared/api.ts';
import { countLabel } from '../../../shared/format.ts';
import { newId } from '../../../shared/id.ts';
import { isSafeHttpUrl } from '../../../shared/links.ts';
import type { WishlistItem } from '../../../shared/schemas.ts';
import { anySignal } from '../../lib/abort.ts';
import { mapLimit } from '../../lib/concurrency.ts';
import { AppError, throwIfAborted } from '../../lib/errors.ts';
import { clip } from '../../lib/prompt.ts';
import { MAX_PAGE_TEXT } from '../../providers/web/extract.ts';
import { mapsPage, NAMELESS_EXPLANATION, parseMapsUrl, shortLink } from '../../providers/web/mapsUrl.ts';
import { oneLine } from '../../providers/web/text.ts';
import { publicHttpUrl } from '../../providers/web/urlGuard.ts';
import { LlmError, WebFetchError, type AppDeps, type LlmProvider, type ScrapedPage } from '../../types.ts';
import { readAttachment } from './attachment.ts';
import { haystack, namedIn } from './checks.ts';
import {
  askForPlaces,
  type CheckedExtraction,
  checkExtraction,
  MAX_PLACES,
  MAX_SOURCE_CHARS,
} from './extraction.ts';
import {
  distinct,
  MAX_ENTRIES,
  mapsLinksIn,
  parseStructured,
  seedsFromMapsUrl,
  seedsFromStructured,
  townOf,
  type MapsLink,
  type ParsedFile,
} from './formats.ts';
import { nameSimilarity, SAME_PLACE } from '../../providers/places/nameMatch.ts';
import { closest, matchSeeds, MAX_LOOKUPS, type MatchContext, type MatchResult, type Seed } from './match.ts';
import { checkRun, requireModel, withRun, type ImportLimits, type Run } from './run.ts';

export { importBooking } from './booking.ts';

/** Each one is a request to Google. */
const MAX_SHORT_LINKS = 25;
/** Places kept from one file. More than anyone can go through in a review. */
const MAX_LISTED = 300;
/** A page with less text than this was probably not readable by us. */
const THIN_PAGE = 200;
/** A video is billed by its length, and hours of it would not be watched in time anyway. */
const WATCHED_MINUTES = 30;

interface Draft {
  type: WishlistItem['type'];
  content: string;
  seeds: readonly Seed[];
  possibleName: string;
  summary?: string;
  tags?: string[];
  source?: WishlistItem['source'];
  notices?: string[];
}

/** How many of the places have a spot on the map, and whose word that is. */
function tally({ places, matched }: MatchResult): string {
  const total = places.length;
  const pinned = places.filter(({ place, location }) => !place && location).length;
  const rest = matched + pinned < total ? ' The rest are kept in your list by name.' : '';
  if (total === 0) return 'No places were found in this.';
  if (pinned === 0 && rest) return `Found ${matched} of ${countLabel(total, 'place')} on the map.${rest}`;
  if (pinned === 0)
    return total === 1 ? 'Found the place on the map.' : `Found all ${total} places on the map.`;
  if (total === 1) return 'This place is pinned where your source puts it.';
  const on = rest ? `${matched + pinned} of ${total} places are` : `All ${total} places are`;
  const by = matched === 0 ? '' : `${pinned} of them `;
  return `${on} on the map, ${by}pinned where your source puts ${pinned === 1 ? 'it' : 'them'}.${rest}`;
}

/** Looks the places up and assembles the wishlist item. */
async function finish(run: Run, context: MatchContext, draft: Draft): Promise<ImportResponse> {
  const result = await matchSeeds(run, draft.seeds, context);
  const { places, matched, incomplete, untried } = result;
  const total = places.length;
  const notices = [...(draft.notices ?? []), tally(result)];
  if (untried > 0) {
    notices.push(`This list is long, so only ${MAX_LOOKUPS} of its places were looked up on the map.`);
  }
  if (incomplete && matched < total) notices.push('Some places could not be looked up just now.');

  return {
    item: {
      id: newId('imp'),
      type: draft.type,
      content: draft.content,
      analysis: {
        possibleName: draft.possibleName,
        summary: draft.summary ?? (total > 0 ? `${countLabel(total, 'place')} found.` : ''),
        tags: draft.tags ?? [],
      },
      places,
      source: draft.source,
      createdAt: run.deps.now().toISOString(),
    },
    notices,
  };
}

/* Links ----------------------------------------------------------------------------------------- */

function sourceOf(page: ScrapedPage): WishlistItem['source'] {
  return {
    title: oneLine(page.title, 200),
    siteName: oneLine(page.siteName, 80),
    author: oneLine(page.author, 120),
    thumbnailUrl: isSafeHttpUrl(page.imageUrl) ? page.imageUrl : undefined,
    url: isSafeHttpUrl(page.url) ? page.url : undefined,
  };
}

/** What the model reads about a page, and what its quotes are checked against. */
function materialOf(page: ScrapedPage): string {
  const listing = page.structured.length > 0 ? clip(JSON.stringify(page.structured), 6000) : '';
  return [page.title, page.description, listing && `Listing data: ${listing}`, page.text]
    .filter(Boolean)
    .join('\n\n');
}

function pageNotices(page: ScrapedPage): string[] {
  const notices: string[] = [];
  if (page.via === 'preview_only') {
    notices.push(
      `${page.siteName ?? 'That site'} only shows a preview of this link. ` +
        'For every place in it, paste the caption or upload a screenshot.',
    );
  }
  if (page.via === 'reader') {
    notices.push(
      'This page could not be read directly, so its link was sent to a third-party reading service (Jina Reader).',
    );
  }
  if (page.text.length >= MAX_PAGE_TEXT - 1)
    notices.push('This is a long page: only the first part was read.');
  return notices;
}

/** The places of a maps link that can be shown: a bare Google place id means something to Google only. */
const placesOf = (run: Run, url: string, given?: Omit<MapsLink, 'url'>) =>
  seedsFromMapsUrl(url, given).filter(
    (seed) => !seed.unnamed || seed.location || run.deps.places.id === 'google',
  );

/** A maps link names its place (or route) itself: no model needed. */
function fromMaps(run: Run, req: ImportUrlRequest, page: ScrapedPage): Promise<ImportResponse> {
  const seeds = placesOf(run, page.url);
  const route = parseMapsUrl(page.url).kind === 'directions';
  // for maps links the description is our own explanation of why nothing could be read
  const notices = seeds.length === 0 ? [page.description ?? NAMELESS_EXPLANATION] : [];
  if (route && seeds.length > 0) notices.push('These are the stops named in the route link.');
  return finish(run, req, {
    type: 'url',
    content: req.url,
    seeds,
    possibleName: route ? 'Google Maps route' : (seeds[0]?.name ?? 'Google Maps link'),
    summary: route
      ? `${countLabel(seeds.length, 'stop')} from a Google Maps route.`
      : 'Saved from Google Maps.',
    source: sourceOf(page),
    notices,
  });
}

/** Model failures after which the page's title and description are still worth reading. */
const canDoWithout = (err: unknown) =>
  err instanceof LlmError &&
  [
    'unsupported',
    'upstream',
    'invalid_output',
    'timeout',
    'safety_blocked',
    'grounding_unavailable',
  ].includes(err.code);

/** Said when the material names more places than are taken from it. */
const cut = (found: CheckedExtraction) =>
  found.full ? [`This names many places: only the first ${MAX_PLACES} were taken.`] : [];

/** Lets the model open a public page this server could not read. `undefined` if it could not either. */
async function readByModel(
  run: Run,
  llm: LlmProvider,
  req: ImportUrlRequest,
  address: string,
  page?: ScrapedPage,
): Promise<ImportResponse | undefined> {
  const url = publicHttpUrl(address);
  if (!url) return undefined;
  checkRun(run);
  let answer;
  try {
    answer = await askForPlaces(llm, {
      purpose: 'import.extract',
      label: 'page',
      text: page ? materialOf(page) : '',
      pageUrl: url,
      signal: run.signal,
    });
  } catch (err) {
    if (canDoWithout(err)) return undefined;
    throw err;
  }
  // only trust it when the provider confirms the page was retrieved
  if (answer.object.contentRead === false || answer.sources.length === 0) return undefined;
  const found = checkExtraction(answer.object);
  if (found.seeds.length === 0) return undefined;
  return finish(run, req, {
    type: 'url',
    content: req.url,
    seeds: found.seeds,
    possibleName: found.possibleName ?? oneLine(page?.title, 80) ?? 'Saved page',
    summary: found.summary,
    tags: found.tags,
    source: page ? sourceOf(page) : { url },
    notices: [
      'The AI opened this page itself, so the names could not be checked here. Please verify them.',
      ...cut(found),
    ],
  });
}

interface Reading {
  found: CheckedExtraction;
  notices: string[];
}

const nothing: CheckedExtraction = { tags: [], seeds: [], full: false };

/** Watches a video, within its own time budget. `undefined` falls back to the title and description. */
async function watch(run: Run, llm: LlmProvider, page: ScrapedPage): Promise<Reading | undefined> {
  const { videoUrl } = page;
  if (!videoUrl) return undefined;
  checkRun(run);
  const patience = AbortSignal.timeout(run.limits.videoMs);
  const ask = (minutes?: number) =>
    askForPlaces(llm, {
      purpose: 'import.extract',
      label: 'video details',
      text: materialOf(page),
      video: { fileUri: videoUrl, ...(minutes ? { seconds: minutes * 60 } : {}) },
      signal: anySignal([run.signal, patience]),
    });
  try {
    const answer = await ask(WATCHED_MINUTES).catch((err: unknown) => {
      // a video that ends earlier may be refused for the part asked for, and is not long
      if (err instanceof LlmError && err.status === 400) return ask();
      throw err;
    });
    const found = checkExtraction(answer.object);
    const seen = `Places were picked up from the video itself (its first ${WATCHED_MINUTES} minutes at most): check the names.`;
    return { found, notices: found.seeds.length > 0 ? [seen] : [] };
  } catch (err) {
    const outOfPatience = patience.aborted && !run.signal.aborted;
    if (outOfPatience || canDoWithout(err)) return undefined;
    throw err;
  }
}

async function readPage(run: Run, llm: LlmProvider, page: ScrapedPage): Promise<Reading> {
  const watched = await watch(run, llm, page);
  if (watched) return watched;
  const material = materialOf(page);
  if (!material.trim()) return { found: nothing, notices: [] };
  checkRun(run);
  const answer = await askForPlaces(llm, {
    purpose: 'import.extract',
    label: 'page',
    text: material,
    signal: run.signal,
  });
  return {
    found: checkExtraction(answer.object, material),
    notices: page.videoUrl ? ['The video could not be watched, so only its description was read.'] : [],
  };
}

async function fromPage(run: Run, req: ImportUrlRequest, page: ScrapedPage): Promise<ImportResponse> {
  checkRun(run);
  if (page.via === 'maps_url') return fromMaps(run, req, page);

  const listed = seedsFromStructured(page.structured);
  const notices = pageNotices(page);
  const draft = {
    type: 'url' as const,
    content: req.url,
    source: sourceOf(page),
    possibleName: oneLine(page.title, 80) ?? page.siteName ?? 'Saved link',
  };
  const fromListing = (why: string) =>
    finish(run, req, { ...draft, seeds: listed, notices: [...notices, why] });

  const llm = run.deps.llm;
  if (!llm) {
    if (listed.length === 0) {
      // a link with nothing readable behind it needs no model to say so
      if (materialOf(page).trim()) requireModel(run);
      return finish(run, req, { ...draft, seeds: [], notices });
    }
    return fromListing("Read from the page's own listing data: without the AI model the text was not read.");
  }

  // a post is as short as its caption, and there is no more of it to open
  const unread = ['html', 'reader'].includes(page.via) && page.text.length < THIN_PAGE;
  if (unread && listed.length === 0) {
    const read = await readByModel(run, llm, req, page.url, page);
    if (read) return read;
  }

  let reading: Reading;
  try {
    reading = await readPage(run, llm, page);
  } catch (err) {
    // the page's own listing data is a useful partial result when the model fails
    if (listed.length === 0 || !(err instanceof LlmError) || err.code === 'aborted') throw err;
    return fromListing("The AI model could not be reached, so only the page's listing data was read.");
  }
  const { found } = reading;
  return finish(run, req, {
    ...draft,
    seeds: found.seeds.length > 0 ? found.seeds : listed,
    possibleName: found.possibleName ?? draft.possibleName,
    summary: found.summary,
    tags: found.tags,
    notices: [...notices, ...reading.notices, ...cut(found)],
  });
}

async function fromUrl(run: Run, req: ImportUrlRequest): Promise<ImportResponse> {
  const address = req.url.trim();
  const maps = parseMapsUrl(address);
  // a full maps link says which place on its own: no request and no model
  if (maps.kind !== 'unknown' && maps.kind !== 'short') {
    return fromMaps(run, req, mapsPage(address, maps));
  }
  checkRun(run);
  let page: ScrapedPage;
  try {
    page = await run.deps.web.fetchPage(address, run.signal);
  } catch (err) {
    // refused, oversized and too slow addresses are final
    if (!(err instanceof WebFetchError) || (err.code !== 'upstream' && err.code !== 'unsupported')) throw err;
    const llm = run.deps.llm;
    const read = llm ? await readByModel(run, llm, req, address) : undefined;
    if (read) return read;
    throw err.code === 'upstream'
      ? new AppError(
          'upstream_error',
          'That page could not be read. Paste its text or upload a screenshot instead.',
        )
      : new AppError(
          'bad_request',
          'That link is not a web page that can be read. Paste its text or upload a screenshot instead.',
        );
  }
  return fromPage(run, req, page);
}

/* Text and files -------------------------------------------------------------------------------- */

interface Followed {
  /** For each link, the places it stands for. */
  seeds: Seed[][];
  /** Links that leave nothing to keep. */
  lost: number;
  /** Why some links stand for no place at all. */
  notices: string[];
}

/**
 * Reads maps links, following the short ones so each names its place. Only the first few are requested;
 * the name the traveler's own file gave the others (or a link that fails) is kept.
 */
async function followLinks(run: Run, links: readonly MapsLink[]): Promise<Followed> {
  const notices = new Set<string>();
  let requested = 0;
  let lost = 0;
  const seeds = await mapLimit(
    links,
    4,
    async ({ url, name, note, address }): Promise<Seed[]> => {
      throwIfAborted(run.caller);
      const short = shortLink(url) !== undefined;
      // out of time: the rest of the list is still returned
      if (!short || (requested < MAX_SHORT_LINKS && !run.signal.aborted)) {
        if (short) requested++;
        try {
          const page = short
            ? await run.deps.web.fetchPage(url, run.signal)
            : mapsPage(url, parseMapsUrl(url));
          if (page.via === 'maps_url') {
            const found = placesOf(run, page.url, { name, note });
            if (found.length > 0) return found;
            const { kind } = parseMapsUrl(page.url);
            // a list or a custom map is no place, whatever stands beside its link
            if (kind === 'list' || kind === 'custom_map') {
              notices.add(page.description ?? NAMELESS_EXPLANATION);
              return [];
            }
          }
        } catch (err) {
          if (run.caller.aborted) throw err;
          run.deps.logger.debug('import: a maps link could not be followed');
        }
      }
      if (name) return [{ name, note, city: townOf(address) }];
      lost++;
      return [];
    },
    run.caller,
  );
  return { seeds, lost, notices: [...notices] };
}

/** A link says exactly which place the words mean: a place that both name gets the spot of the link. */
function withLinks(read: readonly Seed[], links: readonly MapsLink[], followed: readonly Seed[][]): Seed[] {
  const seeds = read.map((seed) => ({ ...seed }));
  const extra: Seed[] = [];
  const located = new Set<Seed>();
  for (const [i, places] of followed.entries()) {
    const words = haystack(links[i]?.name ?? '');
    for (const place of places) {
      const free = seeds.filter((seed) => !located.has(seed));
      const alike = free.find((seed) => nameSimilarity(seed.name, place.name) >= SAME_PLACE);
      // "the pink church: <link>": what stands beside the link is the place, by another name
      const beside = places.length === 1 ? free.filter((seed) => namedIn(words, seed.name)) : [];
      const twin = alike ?? (beside.length === 1 ? beside[0] : undefined);
      if (!twin) {
        extra.push(place);
        continue;
      }
      located.add(twin);
      const { location, precision, placeId } = place;
      Object.assign(twin, { location, precision, placeId, city: twin.city ?? place.city });
      if (alike) continue;
      twin.note = clip([twin.name, twin.note].filter(Boolean).join(' · '), 300);
      twin.name = place.name;
    }
  }
  return distinct([...seeds, ...extra]);
}

const STORED_TEXT_CHARS = 2000;

/**
 * What the wish list keeps of pasted text. The item is saved with the trip, so a long paste is cut,
 * and a map file is described instead of kept: its markup means nothing to a reader.
 */
function storedText(text: string, file?: ParsedFile): string {
  const pasted = text.trim();
  if (file && /^[<{[]/.test(pasted)) return file.title ? `${file.format}: ${file.title}` : file.format;
  return clip(pasted, STORED_TEXT_CHARS);
}

async function fromFile(run: Run, req: ImportTextRequest, file: ParsedFile): Promise<ImportResponse> {
  const followed = await followLinks(run, file.shortLinks);
  const all = [...file.seeds, ...followed.seeds.flat()];
  const seeds = closest(all, req.near, MAX_LISTED);

  const notices = [...followed.notices];
  const lost = file.skipped + followed.lost;
  if (lost > 0) {
    notices.push(
      `${countLabel(lost, 'entry', 'entries')} had no name or spot that could be read and ${lost === 1 ? 'was' : 'were'} left out.`,
    );
  }
  if (file.truncated) notices.push(`Only the first ${MAX_ENTRIES} entries were read.`);
  if (seeds.length < all.length) {
    notices.push(
      req.near
        ? `Only the ${MAX_LISTED} of ${all.length} places closest to your trip are listed.`
        : `Only the first ${MAX_LISTED} of ${all.length} places are listed.`,
    );
  }

  return finish(run, req, {
    type: 'text',
    content: storedText(req.text, file),
    seeds,
    possibleName: file.title ?? `Places from your ${file.format}`,
    summary: seeds.length > 0 ? `${countLabel(seeds.length, 'place')} from your ${file.format}.` : undefined,
    notices,
  });
}

async function fromText(run: Run, req: ImportTextRequest): Promise<ImportResponse> {
  const text = req.text.trim();
  if (text.length <= 2000 && /^https?:\/\/\S+$/i.test(text)) {
    return fromUrl(run, { url: text, destinationHint: req.destinationHint, near: req.near });
  }
  const file = parseStructured(text);
  if (file) return fromFile(run, req, file);

  const links = mapsLinksIn(text);
  const firstLine = oneLine(text.split('\n', 1)[0], 80) ?? 'Saved notes';
  const draft = { type: 'text' as const, content: storedText(req.text), possibleName: firstLine };
  const fromLinks = ({ seeds, notices }: Followed, why: string) =>
    finish(run, req, { ...draft, seeds: withLinks([], links, seeds), notices: [...notices, why] });

  const llm = run.deps.llm;
  if (!llm) {
    if (links.length === 0) requireModel(run);
    const why = 'Only the map links were read: the rest of the text needs the AI model.';
    return fromLinks(await followLinks(run, links), why);
  }

  checkRun(run);
  const [answer, followed] = await Promise.all([
    askForPlaces(llm, { purpose: 'import.extract', label: 'notes', text, signal: run.signal }).catch(
      (err: unknown) => {
        if (links.length === 0 || !(err instanceof LlmError) || err.code === 'aborted') throw err;
        return err;
      },
    ),
    followLinks(run, links),
  ]);
  if (answer instanceof LlmError) {
    // the links are a useful partial result when the model fails
    if (followed.seeds.flat().length === 0) throw answer;
    return fromLinks(followed, 'The AI model could not be reached, so only the map links were read.');
  }
  const found = checkExtraction(answer.object, text);
  const notices = [...followed.notices];
  if (followed.lost > 0) notices.push(`${countLabel(followed.lost, 'map link')} could not be read.`);
  if (text.length > MAX_SOURCE_CHARS) {
    notices.push('This text is long, so only its first part was read. Paste the rest separately.');
  } else notices.push(...cut(found));
  return finish(run, req, {
    ...draft,
    seeds: withLinks(found.seeds, links, followed.seeds),
    possibleName: found.possibleName ?? firstLine,
    summary: found.summary,
    tags: found.tags,
    notices,
  });
}

/* Entry points ---------------------------------------------------------------------------------- */

export function importFromUrl(
  deps: AppDeps,
  req: ImportUrlRequest,
  signal: AbortSignal,
  limits: Partial<ImportLimits> = {},
): Promise<ImportResponse> {
  return withRun(deps, signal, 'page', limits, (run) => fromUrl(run, req));
}

export function importFromText(
  deps: AppDeps,
  req: ImportTextRequest,
  signal: AbortSignal,
  limits: Partial<ImportLimits> = {},
): Promise<ImportResponse> {
  return withRun(deps, signal, 'text', limits, (run) => fromText(run, req));
}

export function importFromImage(
  deps: AppDeps,
  req: ImportImageRequest,
  signal: AbortSignal,
  limits: Partial<ImportLimits> = {},
): Promise<ImportResponse> {
  return withRun(deps, signal, 'picture', limits, async (run) => {
    const image = readAttachment(req.imageBase64, req.mimeType, { pdf: false });
    const llm = requireModel(run);
    const name = oneLine(req.fileName, 200) ?? 'Screenshot';
    checkRun(run);
    const answer = await askForPlaces(llm, {
      purpose: 'import.image',
      label: 'file name',
      text: `File name: ${name}`,
      images: [image],
      signal: run.signal,
    });
    const found = checkExtraction(answer.object);
    return finish(run, req, {
      type: 'image',
      content: name,
      seeds: found.seeds,
      possibleName: found.possibleName ?? 'Saved screenshot',
      summary: found.summary,
      tags: found.tags,
      notices:
        found.seeds.length > 0
          ? ['Read from your picture: check that the names are right.', ...cut(found)]
          : [],
    });
  });
}
