/**
 * Cleaning for text that came from a model or an outside source before it reaches the traveler, and
 * the name matching that decides whether a provider's result is the place we asked for.
 */
import { clip } from '../../lib/prompt.ts';
import { nameSimilarity, SAME_NAME, SAME_PLACE } from '../../providers/places/nameMatch.ts';

const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu;
const HTML_TAG = /<\/?[a-z!][^<>]*>/gi;
const MARKDOWN_LINK = /!?\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g;
const URL_LIKE = /(?:\b[a-z][a-z0-9+.-]{1,20}:\/\/|\bwww\.|\b(?:javascript|data|mailto|tel):)[^\s<>")\]]*/gi;
const DOMAIN_LIKE =
  /\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|org|net|info|travel|app|io|it|pt|fr|es|de|uk|jp|co)\b(?:\/\S*)?/gi;
const COORDINATES = /-?\d{1,3}\.\d{3,}\s*°?\s*[NS]?\s*[,;/]\s*-?\d{1,3}\.\d{3,}/i;

const WEEKDAY = '(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?s?';
const CLOCK = String.raw`(?:\d{1,2}(?:[:.]\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?|noon|midnight)`;
/** Opening hours are only ever stated by code, from provider data. */
const HOURS_CLAIM = new RegExp(
  [
    String.raw`\b(?:opens?|opening|closes?|closing|closed)\b[^.!?]{0,30}?\b(?:at|from|until|till|by|around)\s+${CLOCK}`,
    String.raw`\b(?:closed|shut|open)\b[^.!?]{0,25}?\b${WEEKDAY}\b`,
    String.raw`\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\s*(?:-|–|—|to)\s*\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)`,
    String.raw`\b\d{1,2}:\d{2}\s*(?:-|–|—)\s*\d{1,2}:\d{2}\b`,
    String.raw`\b24/7\b|\bopen\s+24\s+hours\b`,
  ].join('|'),
  'i',
);
const PRICE_CLAIM =
  /[$€£¥₩₹]\s?\d|\d\s?[€£¥₩₹$]|\b\d+(?:[.,]\d+)?\s?(?:eur|euros?|usd|dollars?|gbp|pounds?|yen|jpy|chf)\b|\b(?:eur|usd|gbp|jpy|chf)\s?\d/i;
const RATING_CLAIM = /\b\d(?:[.,]\d)?\s*(?:\/\s*5\b|out of 5|-?stars?\b)|\brated\s+\d/i;

const BRACKETED = /[([][^()[\]]*[)\]]/g;

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

function scrub(text: string): string {
  return text
    .replace(INVISIBLE, (ch) => (ch === '\n' || ch === '\t' ? ' ' : ''))
    .replace(MARKDOWN_LINK, '$1')
    .replace(HTML_TAG, ' ');
}

const isFactClaim = (sentence: string) =>
  COORDINATES.test(sentence) ||
  HOURS_CLAIM.test(sentence) ||
  PRICE_CLAIM.test(sentence) ||
  RATING_CLAIM.test(sentence);

/** `search` ignores the global flag's position, unlike `test`. */
const hasLink = (sentence: string) => sentence.search(URL_LIKE) >= 0 || sentence.search(DOMAIN_LIKE) >= 0;

/** Chinese and Japanese put no space after a sentence. */
const SENTENCE_END = /(?<=[.!?])\s+|(?<=[。！？])\s*|\n+/;

/*
 * Some of what is cleaned comes straight from a request (imported names and notes, the picked
 * destination), and several patterns above take quadratic time on a long run: 200,000 characters held
 * the server for most of a minute. Only about as much as could be kept is looked at.
 */
const readable = (text: string, max: number) => text.slice(0, max * 4 + 400);

/**
 * Prose from a model: sentences that state links, coordinates, hours, prices or ratings are dropped
 * whole, since only code and providers may state those.
 */
export function cleanProse(text: string | null | undefined, max: number): string {
  if (!text) return '';
  const sentences = scrub(readable(text, max)).split(SENTENCE_END);
  const kept = sentences.filter((s) => !hasLink(s) && !isFactClaim(s));
  return clip(collapse(kept.join(' ')), max);
}

/** A name or label: links are removed, and what has no letter or digit left is nothing. */
export function cleanName(text: string | null | undefined, max = 120): string {
  if (!text) return '';
  const name = collapse(
    scrub(readable(text, max))
      // "(€18, open 9:00-19:00)" after a name is a claim, not part of the name
      .replace(BRACKETED, (aside) => (isFactClaim(aside) ? ' ' : aside))
      .replace(URL_LIKE, ' ')
      .replace(DOMAIN_LIKE, ' ')
      .replace(COORDINATES, ' '),
  ).replace(/^[\s,;:|#*>-]+|[\s,;:|#*<-]+$/g, '');
  return /[\p{L}\p{N}]/u.test(name) ? clip(name, max) : '';
}

export function cleanList(
  values: readonly string[] | null | undefined,
  maxItems: number,
  max: number,
): string[] {
  const out = (values ?? []).map((v) => cleanProse(v, max)).filter(Boolean);
  return [...new Set(out)].slice(0, maxItems);
}

export function cleanTags(values: readonly string[] | null | undefined, maxItems = 8): string[] {
  const out = (values ?? [])
    .map((v) =>
      cleanName(v, 60)
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 30),
    )
    .filter(Boolean);
  return [...new Set(out)].slice(0, maxItems);
}

/* Names ------------------------------------------------------------------------------------------ */

export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function words(text: string): string[] {
  return fold(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

export const nameKey = (text: string) => words(text).join(' ');

const set = (list: string) => new Set(list.split(' '));
/** Words that carry no identity, including the verbs a model likes to put in front of a place. */
const STOPWORDS = set(
  'the a an of and or at in on to for with from by de di del della dei degli da do dos das du des la le les lo il i el los las ' +
    'y e visit explore discover stroll walk walking tour wander through around see lunch dinner breakfast brunch some',
);
/** Words that say what kind of place it is, not which one. */
const GENERIC = set(
  'museum museums museo musei museu gallery galleria gallerie galeria church chiesa igreja basilica cathedral duomo ' +
    'restaurant ristorante restaurante trattoria osteria taverna tavern cafe caffe coffee bar park parco parque garden ' +
    'gardens giardino jardim market mercato mercado square piazza praca plaza temple shrine castle castello castelo ' +
    'palace palazzo palacio tower torre bridge ponte fountain fontana viewpoint miradouro house casa hotel station ' +
    'street via rua old town city historic national central grand new royal saint st san santa sant',
);

function commonPrefix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i;
}

/** Tolerates plurals, inflection and near-spellings ("vatican" / "vaticani"). */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const short = Math.min(a.length, b.length);
  const long = Math.max(a.length, b.length);
  if (short >= 5 && long - short <= 3 && commonPrefix(a, b) >= short - 1) return true;
  if (short < 5 || a.length !== b.length) return false;
  let differences = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) differences++;
  return differences <= 1;
}

function identity(name: string, ignore: ReadonlySet<string>): string[] {
  const all = words(name).filter((w) => !STOPWORDS.has(w));
  const specific = all.filter((w) => !GENERIC.has(w) && !ignore.has(w));
  return specific.length > 0 ? specific : all;
}

const coverage = (of: string[], by: string[]) =>
  of.length === 0 ? 0 : of.filter((w) => by.some((other) => sameWord(w, other))).length / of.length;

function bigrams(text: string): string[] {
  const joined = text.replaceAll(' ', '');
  return Array.from({ length: Math.max(0, joined.length - 1) }, (_, i) => joined.slice(i, i + 2));
}

function dice(a: string, b: string): number {
  const left = bigrams(a);
  const right = bigrams(b);
  if (left.length === 0 || right.length === 0) return a === b ? 1 : 0;
  const pool = [...right];
  let common = 0;
  for (const pair of left) {
    const at = pool.indexOf(pair);
    if (at < 0) continue;
    common++;
    pool.splice(at, 1);
  }
  return (2 * common) / (left.length + right.length);
}

export interface NameMatch {
  /** 0..1, for ranking candidates. */
  score: number;
  match: boolean;
  /** Every distinctive word of each name appears in the other. */
  whole: boolean;
  /** The two names use different scripts, so they cannot be compared. */
  incomparable: boolean;
}

const LATIN = /\p{Script=Latin}/u;

/**
 * Whether a provider's `found` name is the place we asked for. `ignore` holds words shared by
 * everything in the area (the city's name), which identify nothing.
 */
export function matchNames(
  wanted: string,
  found: string,
  ignore: ReadonlySet<string> = new Set(),
): NameMatch {
  [wanted, found] = [asName(wanted), asName(found)];
  if (LATIN.test(wanted) !== LATIN.test(found)) {
    return { score: 0, match: false, whole: false, incomparable: true };
  }
  const a = identity(wanted, ignore);
  const b = identity(found, ignore);
  const forward = coverage(a, b);
  const backward = coverage(b, a);
  const similar = dice(nameKey(wanted), nameKey(found));
  const covered = Math.max(forward, backward);
  return {
    score: 0.5 * covered + 0.25 * forward + 0.25 * similar,
    match: covered >= 0.6 || similar >= 0.65,
    whole: forward === 1 && backward === 1,
    incomparable: false,
  };
}

/*
 * A place name is a few words. Stop titles and imported names have no length limit of their own, and
 * comparing two takes time by the square of it.
 */
const asName = (text: string) => text.slice(0, 200);

/**
 * Whether two names are of one place: "Uffizi" and "Uffizi Gallery". Ponte Vecchio and Palazzo Vecchio
 * are two, and so are a basilica and its square. Asked both ways round, because either may say more
 * than the other: the Pantheon is not "Armando al Pantheon".
 */
export function samePlaceName(a: string, b: string, ignore: ReadonlySet<string> = new Set()): boolean {
  [a, b] = [asName(a), asName(b)];
  if (nameKey(a) === nameKey(b)) return true;
  const known = { areas: [...ignore] };
  return nameSimilarity(a, b, known) >= SAME_PLACE && nameSimilarity(b, a, known) >= SAME_PLACE;
}

/** Whether two names are of one town: "Florence" and "Firenze", but not "Florence" and its cathedral. */
function sameTownName(a: string, b: string): boolean {
  const [left = '', right = ''] = [a, b].map((name) => name.replace(/\b(?:city|town)\b/gi, ' '));
  return nameSimilarity(left, right) >= SAME_NAME && nameSimilarity(right, left) >= SAME_NAME;
}

const partsOf = (title: string) =>
  [title, ...title.split(/\s+(?:and|&|\+)\s+|\s*[,(–—]\s*/i)].filter((part) => part !== '');

/**
 * Whether a stop titled `title` is, or includes, the place: "Colosseum and Roman Forum". A shared word
 * is not enough, or "Armando al Pantheon" would count as the Pantheon.
 */
export const includesPlaceName = (title: string, wanted: string, ignore?: ReadonlySet<string>): boolean =>
  partsOf(asName(title)).some((part) => samePlaceName(part, wanted, ignore));

/** Whether an address or the places of a day include the town: "Via dei Neri 1, Florence". */
export const includesTown = (text: string, town: string): boolean =>
  partsOf(asName(text)).some((part) => sameTownName(part, asName(town)));

const KEEPING =
  /\b(?:keep|leave|except|besides|other than|don'?t|do not|never|without (?:changing|moving|touching))\b/i;

/**
 * Tells whether the traveler's request names a stop as something to change. "Keep the Colosseum"
 * names it too, but not for changing. The request is read once, however many stops there are.
 */
export const namedForChangeIn = (instruction: string): ((title: string) => boolean) =>
  naming(instruction.split(/[.!?;\n]+|,?\s+but\s+/i).filter((sentence) => !KEEPING.test(sentence)));

/** Tells whether one of the sentences names a stop: by its distinctive words, or else word for word. */
function naming(sentences: readonly string[]): (title: string) => boolean {
  const read = sentences.map((sentence) => ({ said: new Set(words(sentence)), key: nameKey(sentence) }));
  return (title) => {
    const name = asName(title);
    const parts = [name, name.split(/\s(?:and|&|-|–)\s|[(:,]/i)[0] ?? name].map((part) => {
      const wanted = identity(part, new Set());
      return { wanted, distinctive: wanted.some((w) => !GENERIC.has(w)), key: nameKey(part) };
    });
    return read.some(({ said, key }) =>
      parts.some((part) =>
        part.distinctive ? part.wanted.every((w) => said.has(w)) : key.includes(part.key),
      ),
    );
  };
}

/** A text without the sentences that name one of these stops. */
export const withoutStops = (text: string, stops: readonly string[]): string =>
  collapse(
    text
      .split(SENTENCE_END)
      .filter((sentence) => !stops.some(naming([sentence])))
      .join(' '),
  );

export const namedForChange = (instruction: string, title: string): boolean =>
  namedForChangeIn(instruction)(title);

const PLACEHOLDER =
  /^(?:unknown|example|placeholder|n\/a)\b|\b(?:tbd|tba)\b|\b(?:nearby|of your choice|free time)\b|\b(?:at|in) an? (?:local|traditional|nice|good|cosy|cozy|small)\b/i;
/**
 * "A quiet café" and "A Local Trattoria" are wishes; "A Brasileira" is a café in Lisbon. So what
 * follows the article decides: a word in lower case, or one that fits any place.
 */
const ARTICLE = /^(?:an?|some|any|another|your)\s+(\S+)/i;
/** "Dinner in Trastevere" names a neighbourhood, not somewhere to eat. */
const MEAL_SOMEWHERE =
  /^(?:breakfast|brunch|lunch|dinner|supper|drinks|coffee|aperitivo|snack)\b.*\b(?:in|near|around)\b/i;
const WALK_SOMEWHERE =
  /^(?:(?:morning|afternoon|evening) )?(?:stroll|walk|wander|explore|relax)\b.*\b(?:in|near|around|through)\b/i;
const CATEGORY = new Set(
  'lunch dinner breakfast brunch meal snack coffee drinks restaurant cafe bar local traditional nice good time free explore stroll walk rest relax in at the near'.split(
    ' ',
  ),
);
const ANY_PLACE = new Set([
  ...CATEGORY,
  ...'quiet small cosy cozy typical casual quick light simple relaxed relaxing leisurely rooftop neighborhood neighbourhood morning afternoon evening night trattoria bistro park museum market shop'.split(
    ' ',
  ),
]);

/** "Lunch at a local trattoria" or "Free time" is a wish, not a place. */
export function isPlaceholderName(name: string, city: string): boolean {
  if (PLACEHOLDER.test(name) || MEAL_SOMEWHERE.test(name)) return true;
  const [, described = ''] = ARTICLE.exec(name) ?? [];
  if (/^\p{Ll}/u.test(described) || ANY_PLACE.has(fold(described))) return true;
  const own = words(name).filter((w) => !CATEGORY.has(w) && !words(city).includes(w));
  return own.length === 0;
}

/**
 * A name a text search cannot be trusted with when the provider returns no names to compare: it
 * would answer with whatever it likes best nearby.
 */
export const isVagueName = (name: string, city: string) =>
  isPlaceholderName(name, city) || WALK_SOMEWHERE.test(name);
