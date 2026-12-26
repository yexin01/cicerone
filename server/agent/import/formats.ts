/**
 * Files and exports travelers paste, read by code alone: KML, GPX, GeoJSON, Google Takeout saved
 * places (JSON and list CSV) and lists of Google Maps links. No model sees them.
 */
import { DOMParser } from 'linkedom';
import { z } from 'zod';
import type { ActivityType, LatLng } from '../../../shared/schemas.ts';
import { nameSimilarity, SAME_PLACE } from '../../providers/places/nameMatch.ts';
import { townIn } from '../../providers/web/mapsLabel.ts';
import { mapsPage, parseMapsUrl, shortLink } from '../../providers/web/mapsUrl.ts';
import { plain, squash } from './checks.ts';
import type { Seed } from './match.ts';

/** Entries read from one file: more than a request can carry of real ones. */
export const MAX_ENTRIES = 2000;
/** Maps links read from running text. */
const MAX_LINKS = 200;

/** A maps link and what stands beside it. */
export interface MapsLink {
  url: string;
  name?: string;
  note?: string;
  address?: string;
}

export interface ParsedFile {
  /** For the traveler: "KML file", "Google Takeout export"... */
  format: string;
  title?: string;
  seeds: Seed[];
  /** Links that only say which place once followed. */
  shortLinks: MapsLink[];
  /** Entries without a usable name or spot (routes, areas, nameless pins). */
  skipped: number;
  /** The file had more entries than are read. */
  truncated: boolean;
}

interface Entry {
  name?: string;
  note?: string;
  location?: LatLng;
  /** Where to look for it when there is no location. */
  address?: string;
  url?: string;
}

const PINNED = 'Pinned spot';
const UNNAMED = 'Place from your Google Maps link';

function validLocation(lat: number, lng: number): LatLng | undefined {
  const usable = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  // exports write 0,0 for "no location"
  return usable && (lat !== 0 || lng !== 0) ? { lat, lng } : undefined;
}

/** The same entry again is one place: a route that ends where it began, a point listed twice. */
export function distinct(seeds: readonly Seed[]): Seed[] {
  const kept = new Map<string, Seed>();
  for (const seed of seeds) {
    // about 100 m; nameless pins are told apart by nothing but where they are
    const digits = seed.unnamed ? 5 : 3;
    const at = seed.location && [seed.location.lat, seed.location.lng].map((n) => n.toFixed(digits)).join();
    const key = `${squash(seed.name) || seed.name}|${at ?? ''}`;
    if (!kept.has(key)) kept.set(key, seed);
  }
  return [...kept.values()];
}

/** What tells where a place is when its link has no position: the town in its address. */
export const townOf = (address: string | undefined) => plain(townIn(address), 80);

/**
 * The places a maps link stands for: one place, or every stop of a route. The link says which place it
 * is, so its own name wins over words beside it that mean something else ("our first dinner"): those
 * are kept as a note.
 */
export function seedsFromMapsUrl(url: string, given: { name?: string; note?: string } = {}): Seed[] {
  const ref = parseMapsUrl(url);
  if (ref.kind === 'directions') {
    const stops = (ref.stops ?? []).flatMap(({ name, address, location }): Seed[] => {
      const known = plain(name, 120);
      if (!known) return [];
      const note = plain(address, 300);
      return [
        location
          ? { name: known, note, location, precision: 'pin' }
          : { name: known, note, city: townOf(address) },
      ];
    });
    return distinct(stops);
  }
  const spot = mapsPage(url, ref).mapsPlace;
  if (!spot) return [];
  const { location, placeId } = spot;
  const own = plain(spot.name, 120);
  const said = plain(given.name, 120);
  const remark = own && said && nameSimilarity(own, said) < SAME_PLACE ? said : undefined;
  const name = remark ? own : (said ?? own);
  const about = [remark, given.note ?? ref.address].filter(Boolean).join(' · ');
  const seed: Seed = {
    name: name ?? (location ? PINNED : UNNAMED),
    note: plain(about, 300),
    location,
    // the map's camera and Google's id of the place only say which part of the world is meant
    precision: location && (ref.coordSource === 'pin' || ref.coordSource === 'query' ? 'pin' : 'area'),
    placeId,
  };
  if (!name) seed.unnamed = true;
  if (!location) seed.city = townOf(ref.address);
  return [seed];
}

/** Turns entries of any file into seeds, within the limit. */
function collect(format: string, title: string | undefined, entries: readonly (Entry | null)[]): ParsedFile {
  const file: ParsedFile = {
    format,
    title: plain(title, 80),
    seeds: [],
    shortLinks: [],
    skipped: 0,
    truncated: false,
  };
  for (const entry of entries) {
    if (file.seeds.length + file.shortLinks.length >= MAX_ENTRIES) {
      file.truncated = true;
      break;
    }
    const name = plain(entry?.name, 120);
    const note = plain(entry?.note, 300);
    const kind = entry?.url ? parseMapsUrl(entry.url).kind : 'unknown';
    if (entry?.url && kind === 'short' && !entry.location) {
      file.shortLinks.push({ url: entry.url, name, note, address: entry.address });
      continue;
    }
    const linked = entry?.url ? seedsFromMapsUrl(entry.url, { name, note }) : [];
    if (entry?.location) {
      const [link] = linked.length === 1 ? linked : [];
      const known = name ?? (link?.unnamed ? undefined : link?.name);
      file.seeds.push({
        name: known ?? PINNED,
        ...(known ? {} : { unnamed: true }),
        note,
        location: entry.location,
        precision: 'pin',
        placeId: link?.placeId,
      });
    } else if (linked.length > 0) {
      file.seeds.push(...linked.slice(0, MAX_ENTRIES - file.seeds.length));
    } else if (name) {
      file.seeds.push({ name, note, city: townOf(entry?.address) });
    } else {
      file.skipped++;
    }
  }
  return { ...file, seeds: distinct(file.seeds) };
}

/* XML: KML and GPX ------------------------------------------------------------------------------ */

interface XmlNode {
  nodeType: number;
  localName?: string;
  textContent: string | null;
  childNodes: ArrayLike<XmlNode>;
  getAttribute?: (name: string) => string | null;
}

const tagOf = (node: XmlNode) => node.localName?.split(':').pop();

const childNodes = (node: XmlNode): XmlNode[] => Array.from(node.childNodes);

/** Every element of the document, in order, without recursion. */
function elements(root: XmlNode): XmlNode[] {
  const found: XmlNode[] = [];
  const stack: XmlNode[] = [root];
  while (stack.length > 0 && found.length < 20_000) {
    const node = stack.pop();
    if (!node) break;
    if (node.nodeType === 1) found.push(node);
    const children = childNodes(node);
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i] as XmlNode);
  }
  return found;
}

const child = (node: XmlNode, tag: string) => childNodes(node).find((c) => tagOf(c) === tag);
const childText = (node: XmlNode | undefined, tag: string) =>
  (node && child(node, tag)?.textContent?.trim()) || undefined;

/** Map files nest a handful of levels. The parser's work grows with depth times size beyond that. */
const MAX_XML_DEPTH = 64;

/*
 * The depth has to be counted exactly as the parser will build the tree: wherever this reader and
 * htmlparser2 (XML mode) disagree about where a tag, a comment or a quoted value ends, a crafted file
 * hides any depth it likes.
 */
const SPACE = /[ \t\n\f\r]/;
const COMMENT_END = /--!?>/g;

const endsName = (c: string) => c === '>' || c === '/' || SPACE.test(c);

function skipSpace(text: string, i: number): number {
  while (i < text.length && SPACE.test(text[i] as string)) i++;
  return i;
}

function nameEnd(text: string, i: number): number {
  while (i < text.length && !endsName(text[i] as string)) i++;
  return i;
}

/** The last character of the comment, CDATA section, declaration or instruction at `at`, or -1. */
function asideEnd(text: string, at: number): number {
  const last = (found: number, length: number) => (found === -1 ? -1 : found + length - 1);
  if (text[at + 1] === '?') return last(text.indexOf('?>', at + 2), 2);
  if (text.startsWith('<!--', at)) {
    COMMENT_END.lastIndex = at + 4;
    const found = COMMENT_END.exec(text);
    return found ? last(found.index, found[0].length) : -1;
  }
  if (text.startsWith('<![CDATA[', at)) return last(text.indexOf(']]>', at + 9), 3);
  let from = at + (text[at + 2] === '-' ? 4 : 3);
  if (text[at + 2] === '[') while (from < at + 9 && text[from] === '<![CDATA['[from - at]) from++;
  return text.indexOf('>', from);
}

/** The `>` of the start tag whose name ends at `i`; one inside a quoted value ends nothing. */
function startTagEnd(text: string, i: number): { end: number; selfClosing: boolean } {
  while (i < text.length) {
    const c = text[i] as string;
    if (c === '>') return { end: i, selfClosing: false };
    if (c === '/') {
      i = skipSpace(text, i + 1);
      if (text[i] === '>') return { end: i, selfClosing: true };
    } else if (SPACE.test(c)) i++;
    else {
      // an attribute name, whose first character may be anything, then perhaps "= value"
      i++;
      while (i < text.length && text[i] !== '=' && !endsName(text[i] as string)) i++;
      i = skipSpace(text, i);
      if (text[i] !== '=') continue;
      i = skipSpace(text, i + 1);
      const quote = text[i];
      if (quote === '"' || quote === "'") {
        const close = text.indexOf(quote, i + 1);
        if (close === -1) break;
        i = close + 1;
      } else while (i < text.length && text[i] !== '>' && !SPACE.test(text[i] as string)) i++;
    }
  }
  return { end: -1, selfClosing: false };
}

/** Whether markup nests deeper than `limit`, found in one pass without parsing it. */
export function nestsDeeperThan(text: string, limit: number): boolean {
  const open: string[] = [];
  let at = text.indexOf('<');
  while (at !== -1) {
    const next = text[at + 1] ?? '';
    let end = at;
    if (next === '!' || next === '?') end = asideEnd(text, at);
    else if (next === '/') {
      const from = skipSpace(text, at + 2);
      if (text[from] === '>') end = from;
      else if (text[from] === '/') end = text.indexOf('>', from + 1);
      else {
        const stop = nameEnd(text, from + 1);
        end = text.indexOf('>', stop);
        // a closing tag nothing opened closes nothing
        const opened = open.lastIndexOf(text.slice(from, stop));
        if (opened !== -1) open.length = opened;
      }
    } else if (next !== '' && !endsName(next)) {
      const stop = nameEnd(text, at + 2);
      const tag = startTagEnd(text, stop);
      end = tag.end;
      if (end !== -1 && !tag.selfClosing && open.push(text.slice(at + 1, stop)) > limit) return true;
    }
    if (end === -1) return false;
    at = text.indexOf('<', end + 1);
  }
  return false;
}

function parseXml(text: string): XmlNode[] {
  if (nestsDeeperThan(text, MAX_XML_DEPTH)) return [];
  // the parser does not expand entities declared in a DTD, so nothing here can blow up or read files
  const document = new DOMParser().parseFromString(text, 'text/xml') as unknown as XmlNode;
  return elements(document);
}

const DRAWING = /^(?:LineString|Polygon|LinearRing|Track|MultiTrack)$/;

function kml(text: string): ParsedFile {
  const all = parseXml(text);
  const title = childText(
    all.find((node) => tagOf(node) === 'Document'),
    'name',
  );
  const entries = all
    .filter((node) => tagOf(node) === 'Placemark')
    .map((mark): Entry | null => {
      const inside = elements(mark);
      const point = inside.find((node) => tagOf(node) === 'Point');
      // routes and areas are drawings, not places to visit
      if (!point && inside.some((node) => DRAWING.test(tagOf(node) ?? ''))) return null;
      const [lng = '', lat = ''] = childText(point, 'coordinates')?.split(',') ?? [];
      return {
        name: childText(mark, 'name'),
        note: childText(mark, 'description') ?? childText(mark, 'address'),
        location: lat && lng ? validLocation(Number(lat), Number(lng)) : undefined,
      };
    });
  return collect('KML file', title, entries);
}

function gpx(text: string): ParsedFile {
  const all = parseXml(text);
  const title = childText(
    all.find((node) => tagOf(node) === 'metadata'),
    'name',
  );
  const points = all.filter((node) => tagOf(node) === 'wpt' || tagOf(node) === 'rtept');
  const entries = points.map((point): Entry | null => {
    const name = childText(point, 'name');
    // unnamed route points only draw the line
    if (!name && tagOf(point) === 'rtept') return null;
    const lat = point.getAttribute?.('lat');
    const lng = point.getAttribute?.('lon');
    return {
      name,
      note: childText(point, 'desc') ?? childText(point, 'cmt'),
      location: lat && lng ? validLocation(Number(lat), Number(lng)) : undefined,
    };
  });
  return collect('GPX file', title, entries);
}

/* GeoJSON and Takeout JSON ---------------------------------------------------------------------- */

const Bag = z.record(z.string(), z.unknown()).catch({});
const FeatureSchema = z.object({
  geometry: z.object({ type: z.string(), coordinates: z.unknown() }).nullish().catch(undefined),
  properties: Bag,
});
const CollectionSchema = z.object({
  type: z.enum(['FeatureCollection', 'Feature']),
  name: z.string().optional().catch(undefined),
  features: z.array(z.unknown()).optional(),
});

const textOf = (...values: unknown[]) =>
  values.find((value): value is string => typeof value === 'string' && value.trim() !== '');

function geoJson(text: string): ParsedFile | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const root = CollectionSchema.safeParse(json);
  if (!root.success) return null;
  const features = root.data.type === 'Feature' ? [json] : (root.data.features ?? []);
  let takeout = false;

  const entries = features.map((raw): Entry | null => {
    const feature = FeatureSchema.safeParse(raw);
    if (!feature.success) return null;
    const { geometry, properties } = feature.data;
    if (geometry && geometry.type !== 'Point') return null;

    // two generations of Takeout saved places, then the plain GeoJSON habits
    const location = Bag.parse(properties.location ?? properties.Location);
    const geo = Bag.parse(location['Geo Coordinates']);
    const url = textOf(properties.google_maps_url, properties['Google Maps URL'], properties.url);
    takeout ||= url !== undefined && ('google_maps_url' in properties || 'Google Maps URL' in properties);

    const point = Array.isArray(geometry?.coordinates) ? (geometry.coordinates as unknown[]) : [];
    const spot =
      validLocation(Number(point[1] ?? Number.NaN), Number(point[0] ?? Number.NaN)) ??
      validLocation(Number(geo.Latitude ?? Number.NaN), Number(geo.Longitude ?? Number.NaN));

    const address = textOf(location.address, location.Address);
    const name = textOf(
      properties.name,
      properties.Name,
      properties.title,
      properties.Title,
      location.name,
      location['Business Name'],
    );
    const comment = textOf(properties.Comment, properties.comment, properties.note, properties.description);
    const note = comment ?? (name ? address : undefined);
    return { name: name ?? address, note, location: spot, address, url };
  });

  return collect(takeout ? 'Google Takeout export' : 'GeoJSON file', root.data.name, entries);
}

/* Sheets of places: Takeout lists and other CSV files -------------------------------------------- */

/** RFC 4180 rows. A quote nobody closes (the one at `stray`) is dropped, or it would eat the rest. */
function csvRows(text: string, delimiter: string, maxRows: number, stray = -1): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let opened = -1;
  for (let i = 0; i < text.length && rows.length < maxRows; i++) {
    if (i === stray) continue;
    const c = text[i] as string;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && cell === '') {
      quoted = true;
      opened = i;
    } else if (c === delimiter) {
      row.push(cell);
      cell = '';
    } else if (c === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (quoted && stray === -1) return csvRows(text, delimiter, maxRows, opened);
  if (cell || row.length > 0) rows.push([...row, cell]);
  return rows;
}

const TITLE_HEADERS = new Set(['title', 'name', 'titre', 'titolo', 'título', 'titel', 'nombre', 'nom']);
const NOTE_HEADERS = new Set(
  'note notes nota notiz comment commento commentaire kommentar comentario description'.split(' '),
);
const LAT_HEADERS = new Set(['lat', 'latitude', 'latitud', 'latitudine', 'breitengrad']);
const LNG_HEADERS = new Set(['lng', 'lon', 'long', 'longitude', 'longitud', 'longitudine', 'längengrad']);
/** A list's own description stands above its header. */
const HEADER_WITHIN = 10;

interface Columns {
  title: number;
  notes: number[];
  url: number;
  lat: number;
  lng: number;
}

/**
 * What the columns of a sheet hold. Takeout writes its headers in the traveler's language and leaves
 * only "URL" alone, always third: title, note, URL, then perhaps tags, and the comment last.
 */
function columnsOf(row: readonly string[]): Columns | undefined {
  const cells = row.map((c) => c.trim().toLowerCase());
  const column = (names: ReadonlySet<string>) => cells.findIndex((c) => names.has(c));
  const url = cells.indexOf('url');
  const [lat, lng] = [column(LAT_HEADERS), column(LNG_HEADERS)];
  const named = column(TITLE_HEADERS);
  if (cells.length < 2 || (url === -1 && (named === -1 || lat === -1 || lng === -1))) return undefined;
  const title = named !== -1 ? named : url === 0 ? 1 : 0;
  const takeout = url === 2 && title === 0 && cells.length <= 5;
  const notes = takeout
    ? [1, ...(cells.length > 3 ? [cells.length - 1] : [])]
    : cells.flatMap((c, i) => (NOTE_HEADERS.has(c) ? [i] : []));
  return { title, notes, url, lat, lng };
}

function csv(text: string): ParsedFile | null {
  for (const delimiter of [',', ';', '\t']) {
    const rows = csvRows(text, delimiter, HEADER_WITHIN + MAX_ENTRIES + 1);
    const at = rows.slice(0, HEADER_WITHIN).findIndex((row) => columnsOf(row) !== undefined);
    const columns = columnsOf(rows[at] ?? []);
    if (!columns) continue;
    const filled = rows.slice(at + 1).filter((row) => row.some((c) => c.trim()));
    // a sentence may hold ", url," as well: words we do not know are headers when links stand below
    const known = (rows[at] ?? []).some((c) => TITLE_HEADERS.has(c.trim().toLowerCase()));
    if (!known && !filled.some((row) => /^https?:/i.test(row[columns.url]?.trim() ?? ''))) continue;
    const degrees = (cell: string | undefined) =>
      cell?.trim() ? Number(cell.trim().replace(',', '.')) : Number.NaN;
    const entries = filled.map((row): Entry => ({
      name: row[columns.title]?.trim() || undefined,
      note: columns.notes
        .map((i) => row[i]?.trim())
        .filter(Boolean)
        .join(' · '),
      url: row[columns.url]?.trim() || undefined,
      location: validLocation(degrees(row[columns.lat]), degrees(row[columns.lng])),
    }));
    return collect('saved places list', undefined, entries);
  }
  return null;
}

/* Maps links in lists and in running text -------------------------------------------------------- */

/** A copied link holds no brackets or quotes, nor the punctuation of scripts without spaces. */
const LINK = /https?:\/\/[^\s<>"“”„«»[\]{}|\\^`「」『』（）【】《》、。，；：！？]+/gi;
/** The sentence around a link goes on right behind it. */
const PUNCTUATION = new Set("'’*,.;:!?…");
const LIST_NUMBER = /^\s*\d{1,3}[.)]\s+/;
const PHONE = /^\+?[\d\s()./-]{6,25}$/;

function trimLink(text: string): string {
  // a bracket is part of the link only when it was opened there
  let loose = text.split(')').length - text.split('(').length;
  let end = text.length;
  for (; end > 0; end--) {
    const last = text[end - 1] as string;
    if (last === ')' ? loose-- <= 0 : !PUNCTUATION.has(last)) break;
  }
  return text.slice(0, end);
}

/** Words beside a link, without list markers, emoji and separators at both ends. */
function beside(text: string): string {
  // far more than any name, so that a hostile line cannot keep the patterns busy
  const words = text
    .slice(0, 400)
    .replace(LIST_NUMBER, '')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/[^\p{L}\p{N}\p{M})]+$/u, '');
  return words.includes('(') ? words : words.replace(/\)+$/, '');
}

const UNFINISHED = /(?:^|\s)(?:an?|and|at|by|from|here|in|is|near|of|on|or|the|to|via|with)$/i;
/** More than a name and a remark: names inside it would be lost if it were taken for one place. */
const isProse = (text: string) => text.length > 80 || text.split(/\s+/).length > 10 || UNFINISHED.test(text);

/** The maps links of a line with the words that belong to each. */
function linksOn(line: string): { links: MapsLink[]; prose: boolean } {
  const found = [...line.matchAll(LINK)].flatMap((match) => {
    const text = trimLink(match[0]);
    if (parseMapsUrl(text).kind === 'unknown') return [];
    return [{ url: shortLink(text) ?? text, from: match.index, to: match.index + text.length }];
  });
  if (found.length === 0) return { links: [], prose: false };
  const gaps = Array.from({ length: found.length + 1 }, (_, i) =>
    line.slice(found[i - 1]?.to ?? 0, found[i]?.from),
  );
  const words = gaps.map(beside);
  // "a walk past <link> and home" is a sentence, "Pantheon: <link> (go early)" is not
  const next = words[0] ? /^\s+[\p{L}\p{N}]/u : /^\s+\p{Ll}/u;
  const prose = words.some(isProse) || gaps.slice(1).some((gap) => next.test(gap));

  // the name stands before each link, or after each when the line begins with one
  const first = words[0] ? 0 : 1;
  const links = found.map(({ url }, i): MapsLink => {
    if (prose) return { url };
    const note = found.length === 1 && first === 0 ? words[1] : undefined;
    return { url, name: words[i + first] || undefined, note: note || undefined };
  });
  return { links, prose };
}

/** A paste that is nothing but maps links, with at most a heading (or one place's name and address). */
function linkList(text: string): ParsedFile | null {
  const links: MapsLink[] = [];
  const other: string[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || PHONE.test(line)) continue;
    const { links: listed, prose } = linksOn(line);
    links.push(...listed);
    if (listed.length === 0) other.push(line);
    if (prose || other.length > 2 || (listed.length === 0 && isProse(line))) return null;
    if (links.length > MAX_ENTRIES) break;
  }
  const [only] = links;
  if (!only || other.length > (links.length === 1 ? 2 : 1)) return null;
  // the maps app shares "name, address, link"
  const shared = links.length === 1 && !only.name;
  const entries = shared ? [{ ...only, name: other[0], note: other[1], address: other[1] }] : links;
  const file = collect('map links', shared ? undefined : other[0], entries);
  return file.seeds.length + file.shortLinks.length + file.skipped > 0 ? file : null;
}

/** Every maps link inside running text once, for merging with what the model reads. */
export function mapsLinksIn(text: string): MapsLink[] {
  const found = new Map<string, MapsLink>();
  for (const line of text.split('\n')) {
    for (const link of linksOn(line).links) {
      if (found.size >= MAX_LINKS) return [...found.values()];
      if (!found.has(link.url)) found.set(link.url, link);
    }
  }
  return [...found.values()];
}

/** `null` when the text is not one of these formats and needs a reader. */
export function parseStructured(input: string): ParsedFile | null {
  const text = input
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim();
  if (text.startsWith('{')) return geoJson(text);
  if (text.startsWith('<')) {
    const head = text.slice(0, 4000);
    if (/<(?:\w+:)?gpx[\s>]/i.test(head)) return gpx(text);
    if (/<(?:\w+:)?(?:kml|Placemark)[\s>]/.test(head)) return kml(text);
    return null;
  }
  // a CSV export also has a maps link on every line: its header tells them apart
  return csv(text) ?? linkList(text);
}

/* A page's own listing data (JSON-LD) ----------------------------------------------------------- */

const PLACE_KINDS: readonly [type: RegExp, category: ActivityType | undefined][] = [
  [/^(?:Restaurant|CafeOrCoffeeShop|Cafe|FoodEstablishment|Winery|Brewery|Bakery|IceCreamShop)$/, 'food'],
  [/^(?:BarOrPub|Bar|NightClub)$/, 'nightlife'],
  [/^(?:Park|Beach|Zoo|Aquarium)$/, 'nature'],
  [/^(?:Store|ShoppingCenter)$/, 'shopping'],
  [
    /^(?:TouristAttraction|Museum|ArtGallery|LandmarksOrHistoricalBuildings|PlaceOfWorship|Church)$/,
    'culture',
  ],
  [/^(?:Hotel|Hostel|Resort|BedAndBreakfast|LodgingBusiness)$/, undefined],
  [/^(?:Place|LocalBusiness|TouristDestination)$/, undefined],
];

/** The places a page declares about itself; `nodes` are its cleaned travel-related JSON-LD objects. */
export function seedsFromStructured(nodes: readonly Record<string, unknown>[]): Seed[] {
  const seeds: Seed[] = [];
  for (const node of nodes) {
    const types = [node['@type']].flat().map((t) => String(t).replace(/^.*[/:]/, ''));
    const kind = PLACE_KINDS.find(([pattern]) => types.some((type) => pattern.test(type)));
    const name = plain(textOf(node.name), 120);
    if (!kind || !name || seeds.some((seed) => seed.name === name)) continue;
    const address = Bag.parse(node.address);
    const geo = Bag.parse(node.geo);
    const location = validLocation(Number(geo.latitude ?? Number.NaN), Number(geo.longitude ?? Number.NaN));
    seeds.push({
      name,
      category: kind[1],
      city: plain(textOf(address.addressLocality), 80),
      note: plain(textOf(node.description), 300),
      location,
      precision: location ? 'pin' : undefined,
    });
  }
  return seeds;
}
