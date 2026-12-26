/**
 * Guards for text the model wrote before it is stored with a trip. The prompt already asks for all
 * of this; these rules make the important parts hold when the model does not listen. They read
 * English best; other languages are covered for emergency numbers, symbols and links.
 */
import type { DestinationBrief } from '../../../shared/schemas.ts';
import { BARE_SITE, clip } from '../../lib/prompt.ts';

/** Provider-owned facts that model text must not contradict. */
export type KnownFacts = Pick<DestinationBrief, 'plugTypes' | 'drivingSide' | 'emergencyNumber'>;

// a label holds no "[" and a target stops at the next "](", so hostile input stays linear
const MARKDOWN_LINK = /\[([^[\]]*)\]\((?:(?!\]\()[^)])*\)/g;

/** One clean line: no links (ours never come from the model), no markup, no hidden characters. */
export function plain(value: string | undefined, max: number): string | undefined {
  const text = (value ?? '')
    .replace(MARKDOWN_LINK, '$1')
    .replace(/\b(?:https?:\/\/|www\.)[^\s<>()]+/gi, '')
    .replace(/[\p{Cc}\s]+/gu, ' ')
    // zero-width joiners stay between letters: Sinhala and Persian are misspelled without them
    .replace(/(?!(?<=[\p{L}\p{M}])[\u200C\u200D](?=\p{L}))\p{Cf}|\*\*|__|`/gu, '')
    .replace(/\(\s*\)/g, '')
    .replace(/ {2,}/g, ' ')
    .trim();
  return text ? clip(text, max) : undefined;
}

const SENTENCE_END =
  /(?<!\b(?:St|Mt|Dr|e\.g|i\.e|approx|vs)\.)(?<=[.!?])\s+(?=[\p{Lu}\d"“‘(])|(?<=[。！？])/u;

const sentences = (text: string) => text.split(SENTENCE_END).filter((s) => s.trim());

const TEMPERATURE =
  /(?<!\d)\d+\s*(?:°|º|℃|℉|degrees?\b)|\b\d{1,2}\s?C\b|\b(?:[3-9]\d|1[01]\d)\s?F\b|\d\s*(?:-|–|to)\s*-?\d+\s*[CF]\b/;
const WEATHER_WORDS = 'rain|showers?|snow|storms?|sunshine|temperatures?|heatwave|humidity|weather';
const FORECAST = new RegExp(
  [
    '\\bforecast',
    `\\b(?:${WEATHER_WORDS})\\b.*\\b(?:expected|likely|predicted|during your|on (?:several|some|most|many|a few) days|this week)\\b`,
    `\\b(?:expect|expected|likely)\\b.*\\b(?:${WEATHER_WORDS})\\b`,
    '\\bwill (?:rain|snow|be (?:hot|cold|warm|sunny|rainy|cloudy|wet|mild))\\b',
  ].join('|'),
  'i',
);

/** A temperature or a forecast: weather data may steer advice but is never stored. */
export const isWeatherStatement = (text: string) => TEMPERATURE.test(text) || FORECAST.test(text);

const PLUG_TALK = /\b(?:plugs?|adapters?|adaptors?|sockets?|outlets?)\b/i;
const PLUG_TYPES =
  /\b[Tt]ypes?[\s-]+[A-O]\b(?:\s*(?:\/|,|&|\+|\bor\b|\band\b)\s*(?:[Tt]ype[\s-]+)?[A-O]\b)*/g;
// "Emergency", "police", "ambulance" and "fire service" in the languages briefs are written in: a
// wrong number is dangerous in any of them.
const EMERGENCY = [
  'emerg[eê]n[czt]|urg[eê]n[cz]|secours|\\bdial\\b|ambul[aâ]n|carabinieri|vigili del fuoco|pompier|bombe[ir]',
  'fire (?:brigade|department|service)|pol[ií]+(?:c(?!y|ies)|z|ti(?:e|et|en)?(?!\\p{L})|s(?!h))',
  'notruf|notfall|rettung|krankenwagen|feuerwehr|nood(?:n|g)|alarmn|brandweer|brandk|brandv|brannv|n[øö]d(?:n|s|l|f)|räddning',
  'hätä|palokun|nagły|alarmow|pogotow|karetk|straż|tísň|záchran|hasič|(?<!\\p{L})acil|[iİ]tfaiye|khẩn cấp|cảnh sát|cấp cứu|cứu hỏa|darurat|pemadam',
  'έκτακτ|αστυνομ|ασθενοφ|πυροσβεστ|екстрен|поліці|швидк\\p{L}+ допомог|пожежн|экстренн|полици|скор(?:ая|ой|ую)|пожарн',
  'طوارئ|شرطة|إسعاف|إطفاء|חירום|משטר|אמבולנס|כיבוי|आपात|पुलिस|एम्बुलेंस|दमकल|ฉุกเฉิน|ตำรวจ|รถพยาบาล|ดับเพลิง',
  '緊急|紧急|警察|警方|报警|報警|救急|急救|救护|救護|消防|긴급|응급|경찰|구급|소방',
].join('|');
const EMERGENCY_TALK = new RegExp(EMERGENCY, 'iu');
// three or four digits that are not a year, a time or part of a longer figure
const SHORT_NUMBER = /(?<![\d:]|\d[.,])(?!(?:19|20)\d\d)\d{3,4}(?![\d:]|[.,]\d)/g;
// two or five digits are an everyday figure, unless they stand right beside the service: "17 (police)"
const BESIDE = '[^\\d.!?。]{0,16}';
const ODD_NUMBER = '(?<![\\d:]|\\d[.,])(\\d{2}|\\d{5})(?![\\d:%]|[.,]\\d)';
const DIALED = [
  new RegExp(`(?:${EMERGENCY})\\p{L}*${BESIDE}${ODD_NUMBER}`, 'giu'),
  new RegExp(`${ODD_NUMBER}${BESIDE}(?:${EMERGENCY})`, 'giu'),
];
/**
 * What can be said of a trip through several countries without naming one. A plug may fit any of
 * them, but an emergency number has to work in all.
 */
export function factsInCommon(first: KnownFacts, others: KnownFacts[]): KnownFacts {
  const all = [first, ...others];
  const numbers = all.map(({ emergencyNumber }): string[] => emergencyNumber?.match(/\d+/g) ?? []);
  return {
    plugTypes: all.every(({ plugTypes }) => plugTypes)
      ? all.flatMap(({ plugTypes }) => plugTypes ?? [])
      : undefined,
    drivingSide: all.every(({ drivingSide }) => drivingSide === first.drivingSide)
      ? first.drivingSide
      : undefined,
    emergencyNumber: numbers[0]?.filter((n) => numbers.every((known) => known.includes(n))).join(' '),
  };
}

const DRIVING = /\b(?:driv(?:e|es|ing)|traffic (?:keeps|moves|drives))\b[^.!?]{0,40}\bon the (left|right)\b/i;
const UTC_OFFSET = /\b(?:UTC|GMT)\s*[+\-−–]\s*\d/;

/**
 * Whether a sentence disagrees with a fact the app shows next to it, or states one (an emergency
 * number, a time offset) that only a data provider may state.
 */
export function contradictsFacts(sentence: string, facts: KnownFacts): boolean {
  if (UTC_OFFSET.test(sentence)) return true;

  const side = DRIVING.exec(sentence)?.[1]?.toLowerCase();
  if (side && facts.drivingSide && side !== facts.drivingSide) return true;

  // "a type A to type C adapter" is fine for type C sockets; "bring a type G adapter" is not
  if (facts.plugTypes && PLUG_TALK.test(sentence)) {
    const named = (sentence.match(PLUG_TYPES) ?? []).flatMap(
      (group) => group.match(/(?<![A-Za-z])[A-O](?![A-Za-z])/g) ?? [],
    );
    if (named.length > 0 && !named.some((letter) => facts.plugTypes?.includes(letter))) return true;
  }

  if (!EMERGENCY_TALK.test(sentence)) return false;
  const known: string[] = facts.emergencyNumber?.match(/\d+/g) ?? [];
  const beside = DIALED.flatMap((pattern) => [...sentence.matchAll(pattern)].map((match) => match[1]!));
  return [...(sentence.match(SHORT_NUMBER) ?? []), ...beside].some((number) => !known.includes(number));
}

const ABSOLUTE_SAFETY =
  /\b(?:completely|totally|perfectly|absolutely|entirely|100%)\s+safe\b|\bcrime[- ]free\b|\bno (?:crime|risks?|dangers?)\b|\bnothing to worry about\b/i;
const ENTRY_TOPIC =
  /\b(?:visas?|esta|etias|eta|entry permit|travel authori[sz]ation|passports?|identity card|id card)\b/i;
const ENTRY_CLAIM =
  /\bvisa[- ]free\b|\bwithout (?:a )?visa\b|\bno (?:visa|eta|esta|etias|permit)\b|\bnot (?:required|needed)\b|\b(?:do|does|will)(?: not|n['’]t)? (?:need|require)\b|\bneeds? (?:only |a |an )|\b(?:is|are) (?:required|mandatory|compulsory|needed)\b|\bmust\b|\bcan (?:enter|stay|visit)\b/i;
const HEDGE =
  /\b(?:may|might|usually|generally|often|typically|many|some|most|depend\w*|whether|check|verify|confirm|if)\b/i;

/** An entry rule stated as settled fact. */
const isEntryClaim = (sentence: string) =>
  ENTRY_TOPIC.test(sentence) && ENTRY_CLAIM.test(sentence) && !HEDGE.test(sentence);

// The model has no business giving out contacts (the app shows the emergency number from its own
// data), and an address or number planted in a web page must not end up in a stored trip.
const CONTACT = new RegExp(
  [
    String.raw`[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+\.\p{L}{2,}`,
    String.raw`\+\d[\d\s().-]{6,}\d|\b\d{3}[\s.-]\d{3}[\s.-]\d{4}\b|\b0\d{1,3}[\s.-]\d{3,}`,
    BARE_SITE,
  ].join('|'),
  'u',
);

const AMOUNT =
  /[€$£¥₹฿]\s?\d|\d[\d.,]*\s?(?:€|£|¥|\$|(?:EUR|USD|GBP|JPY|CHF|CAD|AUD|euros?|dollars?|pounds?|yen)\b)|\b(?:EUR|USD|GBP|JPY|CHF|CAD|AUD)\s?\d/i;

const acceptable = (sentence: string, facts: KnownFacts) =>
  !isWeatherStatement(sentence) &&
  !contradictsFacts(sentence, facts) &&
  !CONTACT.test(sentence) &&
  !ABSOLUTE_SAFETY.test(sentence) &&
  !isEntryClaim(sentence);

/** Prose with the sentences we will not store removed; `undefined` when nothing is left. */
export function cleanProse(value: string | undefined, facts: KnownFacts, max: number): string | undefined {
  const text = plain(value, max * 2);
  if (!text) return undefined;
  const kept = sentences(text).filter((s) => acceptable(s, facts));
  return kept.length > 0 ? clip(kept.join(' '), max) : undefined;
}

export function cleanList(
  values: string[] | undefined,
  facts: KnownFacts,
  maxItems: number,
  maxChars: number,
): string[] | undefined {
  const seen = new Set<string>();
  const items: string[] = [];
  for (const value of values ?? []) {
    const item = cleanProse(value, facts, maxChars);
    if (!item || seen.has(item.toLowerCase())) continue;
    seen.add(item.toLowerCase());
    items.push(item);
  }
  return items.length > 0 ? items.slice(0, maxItems) : undefined;
}

/** Packing items are things: "Umbrella (rain expected)" is stored as "Umbrella". */
export function cleanPacking(values: string[] | undefined, facts: KnownFacts): string[] | undefined {
  const things = (values ?? []).map((value) => {
    const item = plain(value, 240);
    if (!item || !isWeatherStatement(item)) return item ?? '';
    const bare = item.replace(/\s*\([^)]*\)/g, (aside) => (isWeatherStatement(aside) ? '' : aside));
    if (!isWeatherStatement(bare)) return bare.trim();
    return bare.split(/\s+[-–—]\s+|[:;,]\s+|\s+(?:for|because|since|as|in case)\s+/)[0] ?? '';
  });
  return cleanList(things, facts, 14, 100);
}

export const ENTRY_CAUTION =
  'Entry rules depend on your nationality and can change, so check official government sources before you book and again before you travel.';

/**
 * The entry note: no fees, no rule stated as certain, and (in English) always the advice to check
 * official sources. Without a usable note the standard caution stands alone.
 */
export function cleanEntryNote(
  value: string | undefined,
  facts: KnownFacts,
  language: string,
): string | undefined {
  const text = plain(value, 1200);
  const kept = sentences(text ?? '').filter((s) => acceptable(s, facts) && !AMOUNT.test(s));
  const note = kept.length > 0 ? clip(kept.join(' '), 600) : undefined;
  // we only have the standard caution in English; the UI shows its own disclaimer in any case
  if (!/^en\b/i.test(language)) return note;
  if (!note) return ENTRY_CAUTION;
  const covered =
    /official|government|embassy|consulate/i.test(note) && /nationalit|passport|citizen/i.test(note);
  return covered ? note : `${note} ${ENTRY_CAUTION}`;
}
