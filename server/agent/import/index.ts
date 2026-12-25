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
import { newId } from '../../../shared/id.ts';
import { isSafeHttpUrl } from '../../../shared/links.ts';
import type { WishlistItem } from '../../../shared/schemas.ts';
import { mapLimit } from '../../lib/concurrency.ts';
import { AppError, throwIfAborted } from '../../lib/errors.ts';
import { clip } from '../../lib/prompt.ts';
import { MAX_PAGE_TEXT } from '../../providers/web/extract.ts';
import { mapsPage, parseMapsUrl } from '../../providers/web/mapsUrl.ts';
import { oneLine } from '../../providers/web/text.ts';
import { publicHttpUrl } from '../../providers/web/urlGuard.ts';
import { LlmError, WebFetchError, type AppDeps, type LlmProvider, type ScrapedPage } from '../../types.ts';
import { readAttachment } from './attachment.ts';
import { squash } from './checks.ts';
import { askForPlaces, type CheckedExtraction, checkExtraction, MAX_SOURCE_CHARS } from './extraction.ts';
import {
  MAX_ENTRIES,
  mapsSeedsIn,
  parseStructured,
  seedsFromMapsUrl,
  seedsFromStructured,
  type ParsedFile,
  type ShortLink,
} from './formats.ts';
import { nameSimilarity } from '../../providers/places/nameMatch.ts';
import { matchSeeds, type MatchContext, type Seed } from './match.ts';
import { checkRun, requireModel, withRun, type ImportLimits, type Run } from './run.ts';

export { importBooking } from './booking.ts';

const MAX_SHORT_LINKS = 10;
/** A page with less text than this was probably not readable by us. */
const THIN_PAGE = 200;

interface Draft {
  type: WishlistItem['type'];
  content: string;
  seeds: Seed[];
  possibleName: string;
  summary?: string;
  tags?: string[];
  source?: WishlistItem['source'];
  notices?: string[];
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Looks the places up and assembles the wishlist item. */
async function finish(run: Run, context: MatchContext, draft: Draft): Promise<ImportResponse> {
  const { places, matched, incomplete } = await matchSeeds(run, draft.seeds, context);
  const notices = [...(draft.notices ?? [])];
  const total = places.length;
  if (total === 0) notices.push('No places were found in this.');
  else if (matched === total) {
    notices.push(total === 1 ? 'Found the place on the map.' : `Found all ${total} places on the map.`);
  } else {
    notices.push(
      `Found ${matched} of ${count(total, 'place')} on the map. The rest are kept in your list by name.`,
    );
  }
  if (incomplete && matched < total) notices.push('Some places could not be looked up just now.');

  return {
    item: {
      id: newId('imp'),
      type: draft.type,
      content: draft.content,
      analysis: {
        possibleName: draft.possibleName,
        summary: draft.summary ?? `${count(total, 'place')} saved.`,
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

/** A maps link names its place (or route) itself: no model needed. */
function fromMaps(run: Run, req: ImportUrlRequest, page: ScrapedPage): Promise<ImportResponse> {
  let seeds = seedsFromMapsUrl(page.url);
  const spot = page.mapsPlace;
  if (seeds.length === 0 && spot?.name) {
    const location = spot.location;
    seeds = [{ name: spot.name, location, precision: location ? 'pin' : undefined, placeId: spot.placeId }];
  }
  const route = parseMapsUrl(page.url).kind === 'directions';
  // for maps links the description is our own explanation of why nothing could be read
  const notices = seeds.length === 0 && page.description ? [page.description] : [];
  if (route && seeds.length > 0) notices.push('These are the stops named in the route link.');
  return finish(run, req, {
    type: 'url',
    content: req.url,
    seeds,
    possibleName: route ? 'Google Maps route' : (seeds[0]?.name ?? 'Google Maps link'),
    summary: route ? `${count(seeds.length, 'stop')} from a Google Maps route.` : 'Saved from Google Maps.',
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
    notices: ['The AI opened this page itself, so the names could not be checked here. Please verify them.'],
  });
}

interface Reading {
  found: CheckedExtraction;
  notices: string[];
}

const nothing: CheckedExtraction = { tags: [], seeds: [], unsupported: 0 };

/** Watches a video, within its own time budget. `undefined` falls back to the title and description. */
async function watch(run: Run, llm: LlmProvider, page: ScrapedPage): Promise<Reading | undefined> {
  if (!page.videoUrl) return undefined;
  checkRun(run);
  const patience = AbortSignal.timeout(run.limits.videoMs);
  try {
    const answer = await askForPlaces(llm, {
      purpose: 'import.extract',
      label: 'video details',
      text: materialOf(page),
      videoUrl: page.videoUrl,
      signal: AbortSignal.any([run.signal, patience]),
    });
    const found = checkExtraction(answer.object);
    return {
      found,
      notices:
        found.seeds.length > 0 ? ['Places were picked up from the video itself: check the names.'] : [],
    };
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

  const unread = page.via !== 'preview_only' && !page.videoUrl && page.text.length < THIN_PAGE;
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
    notices: [...notices, ...reading.notices],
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

/**
 * Follows short maps links so each one names its place. Only the first few are requested; the name
 * the traveler's own file gave the others (or a link that fails) is kept. `lost` counts the entries
 * that leave nothing to keep.
 */
async function followLinks(run: Run, links: readonly ShortLink[]): Promise<{ seeds: Seed[]; lost: number }> {
  const found = await mapLimit(
    links,
    2,
    async ({ url, name, note }, index): Promise<Seed[]> => {
      throwIfAborted(run.caller);
      // out of time: the rest of the list is still returned
      if (index < MAX_SHORT_LINKS && !run.signal.aborted) {
        try {
          const page = await run.deps.web.fetchPage(url, run.signal);
          if (page.via === 'maps_url') {
            const seeds = seedsFromMapsUrl(page.url, { name, note });
            if (seeds.length > 0) return seeds;
          }
        } catch (err) {
          if (run.caller.aborted) throw err;
          run.deps.logger.debug('import: a maps link could not be followed');
        }
      }
      return name ? [{ name, note }] : [];
    },
    run.caller,
  );
  return { seeds: found.flat(), lost: found.filter((seeds) => seeds.length === 0).length };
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
  const all = [...file.seeds, ...followed.seeds];
  const seeds = all.slice(0, MAX_ENTRIES);

  const notices: string[] = [];
  const lost = file.skipped + followed.lost;
  if (lost > 0) {
    notices.push(
      `${count(lost, 'entry', 'entries')} had no name or spot that could be read and ${lost === 1 ? 'was' : 'were'} left out.`,
    );
  }
  if (file.truncated || all.length > MAX_ENTRIES) {
    notices.push(`Only the first ${MAX_ENTRIES} entries were read.`);
  }

  return finish(run, req, {
    type: 'text',
    content: storedText(req.text, file),
    seeds,
    possibleName: file.title ?? `Places from your ${file.format}`,
    summary: `${count(seeds.length, 'place')} from your ${file.format}.`,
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

  const linked = mapsSeedsIn(text);
  const firstLine = oneLine(text.split('\n', 1)[0], 80) ?? 'Saved notes';
  const llm = run.deps.llm;
  if (!llm) {
    if (linked.length === 0) requireModel(run);
    return finish(run, req, {
      type: 'text',
      content: storedText(req.text),
      seeds: linked,
      possibleName: firstLine,
      notices: ['Only the map links were read: the rest of the text needs the AI model.'],
    });
  }

  checkRun(run);
  const answer = await askForPlaces(llm, {
    purpose: 'import.extract',
    label: 'notes',
    text,
    signal: run.signal,
  });
  const found = checkExtraction(answer.object, text);
  // the model is not shown to keep links, so places they name are added here
  const extra = linked.filter((l) => !found.seeds.some((s) => nameSimilarity(s.name, l.name) >= 0.8));
  const added = [...new Map(extra.map((seed) => [squash(seed.name), seed])).values()];
  return finish(run, req, {
    type: 'text',
    content: storedText(req.text),
    seeds: [...found.seeds, ...added],
    possibleName: found.possibleName ?? firstLine,
    summary: found.summary,
    tags: found.tags,
    notices:
      text.length > MAX_SOURCE_CHARS
        ? ['This text is long, so only its first part was read. Paste the rest separately.']
        : undefined,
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
      notices: found.seeds.length > 0 ? ['Read from your picture: check that the names are right.'] : [],
    });
  });
}
