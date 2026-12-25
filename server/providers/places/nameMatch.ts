/**
 * How likely two names are to mean the same place. Used to reject look-alikes returned by fuzzy
 * search: a wrong match is worse than an unverified stop.
 */

/** Scores at or above this are accepted as the same place. */
export const SAME_PLACE = 0.6;

const MAX_CHARS = 120;

const LETTERS: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ł: 'l', ı: 'i' };

/** Words that say nothing about which place it is, including the verbs of an itinerary title. */
const GENERIC = new Set(
  [
    'the a an of and at in on to by for with from',
    'il lo la le gli i l un una di del della delle degli dei dell da al alla nel',
    'de du des les el los las y et und der die das am im zum zur do dos o os',
    'restaurant ristorante trattoria osteria pizzeria cafe caffe bar bistro',
    'hotel hostel albergo museum museo musee gallery galleria gallerie temple shrine',
    'visit explore tour lunch dinner breakfast stroll walk see discover morning evening',
  ]
    .join(' ')
    .split(' '),
);

/** Two names whose kinds differ ("... Hotel" and "... Museum") are rarely the same place. */
const KINDS: string[][] = [
  'hotel hostel albergo inn guesthouse'.split(' '),
  'museum museo musee gallery galleria gallerie pinacoteca'.split(' '),
  'restaurant ristorante trattoria osteria pizzeria cafe caffe bar bistro bakery gelateria'.split(' '),
  'church chiesa basilica cathedral duomo temple shrine'.split(' '),
  'park parco garden gardens giardino jardin villa'.split(' '),
  'market mercato mercado'.split(' '),
];

/** A shop, ticket office or bus stop named after a sight is not the sight. */
const ANCILLARY = new Set(
  'shop store souvenir gift bookshop ticket tickets biglietteria office parking toilet toilets wc entrance kiosk atm locker lockers cloakroom metro bus stop'.split(
    ' ',
  ),
);

/** Lower case, without accents and punctuation. */
export function normalizeName(text: string): string {
  return text
    .slice(0, MAX_CHARS)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[ßæœøđłı]/g, (c) => LETTERS[c] ?? c)
    .replace(/['’`]s\b/g, 's')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Every way of writing "saint" counts as the same word. */
const SAINT = new Set('st san santa santo sant saint sankt sao'.split(' '));

const words = (text: string) =>
  normalizeName(text)
    .split(' ')
    .filter(Boolean)
    .map((word) => (SAINT.has(word) ? 'san' : word));

function distinctive(all: string[]): string[] {
  const kept = all.filter((word) => !GENERIC.has(word));
  return kept.length > 0 ? kept : all;
}

/** Length of the longest common subsequence. */
function commonLength(a: string, b: string): number {
  let previous = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const current = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      current[j] =
        a[i - 1] === b[j - 1] ? (previous[j - 1] ?? 0) + 1 : Math.max(previous[j] ?? 0, current[j - 1] ?? 0);
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/**
 * Whether two words are the same word: equal, an inflection ("Roman", "Romanum"), or for long words
 * a close spelling ("Colosseo", "Colosseum"). Short words must be equal: "Mario" is not "Maria".
 */
function sameWord(a: string, b: string): number {
  if (a === b) return 1;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 5 && long.startsWith(short)) return short.length / long.length;
  if (short.length < 6) return 0;
  const ratio = (2 * commonLength(a, b)) / (a.length + b.length);
  return ratio >= 0.75 ? ratio : 0;
}

const length = (list: readonly string[]) => list.reduce((sum, word) => sum + word.length, 0);

function compareWords(a: string[], b: string[]): number {
  const left = [...b];
  const unmatched: string[] = [];
  let matched = 0;
  for (const word of a) {
    let best = -1;
    let score = 0;
    left.forEach((other, i) => {
      const s = sameWord(word, other);
      if (s > score) [best, score] = [i, s];
    });
    if (best < 0) unmatched.push(word);
    else matched += score * (word.length + (left.splice(best, 1)[0]?.length ?? 0));
  }
  if (matched === 0) return 0;
  const total = length(a) + length(b);
  // words left over on both sides ("Castel ..." and "Ponte ...") tell two places apart
  if (unmatched.length > 0 && left.length > 0) return (matched / total) * 0.85;
  if (unmatched.length === 0 && left.length === 0) return matched / total;
  // one name contained in the other: weigh how much of the longer name is covered
  const longer = Math.max(length(a), length(b));
  return 0.4 + 0.6 * Math.min(1, matched / 2 / longer);
}

function kindsOf(all: string[]): number[] {
  return KINDS.flatMap((group, i) => (all.some((word) => group.includes(word)) ? [i] : []));
}

/** 0 (unrelated) to 1 (same name). */
export function nameSimilarity(a: string, b: string): number {
  const rawA = words(a);
  const rawB = words(b);
  if (rawA.length === 0 || rawB.length === 0) return 0;
  if (rawA.join('') === rawB.join('')) return 1;

  const coreA = distinctive(rawA);
  const coreB = distinctive(rawB);
  let score = coreA.join('') === coreB.join('') ? 1 : compareWords(coreA, coreB);
  const kindsA = kindsOf(rawA);
  const kindsB = kindsOf(rawB);
  if (kindsA.length > 0 && kindsB.length > 0 && !kindsA.some((k) => kindsB.includes(k))) score *= 0.6;
  const extra = (from: string[], other: string[]) =>
    from.some((word) => ANCILLARY.has(word) && !other.includes(word));
  if (extra(rawA, rawB) || extra(rawB, rawA)) score *= 0.6;
  return score;
}

/** The best score of `name` against any of the names a place is known by. */
export function bestSimilarity(name: string, candidates: readonly (string | undefined)[]): number {
  return candidates.reduce((best, c) => (c ? Math.max(best, nameSimilarity(name, c)) : best), 0);
}
