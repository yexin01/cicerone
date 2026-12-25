/**
 * Pure reading of a Wikivoyage article: which destination string means which page, and the article's
 * plain-text extract cut into the sections a traveler needs, under English keys in every language.
 */
import { countryCodeFor } from '../facts/names.ts';
import { plainText, truncate } from './text.ts';

export const SECTION_KEYS = [
  'understand',
  'get_in',
  'get_around',
  'see',
  'do',
  'eat',
  'drink',
  'sleep',
  'stay_safe',
  'respect',
  'connect',
  'buy',
] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];

const SECTION_CHARS = 2_000;
/**
 * Far above any real article or heading. Anyone can edit these pages and some of the patterns below
 * grow quadratically with their input, so they only ever see short lines and cut sections.
 */
const ARTICLE_CHARS = 400_000;
const HEADING_CHARS = 200;

/** Lower case, no accents, words separated by single spaces. */
export function foldWords(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

function headingTable(table: Partial<Record<SectionKey, string[]>>): Map<string, SectionKey> {
  return new Map(
    SECTION_KEYS.flatMap((key) => (table[key] ?? []).map((heading) => [foldWords(heading), key] as const)),
  );
}

/** Top-level headings of the Wikivoyage editions we can read. Other languages use the English guide. */
export const HEADINGS: ReadonlyMap<string, ReadonlyMap<string, SectionKey>> = new Map(
  Object.entries({
    en: headingTable({
      understand: ['Understand'],
      get_in: ['Get in'],
      get_around: ['Get around'],
      see: ['See'],
      do: ['Do'],
      eat: ['Eat', 'Eat and drink'],
      drink: ['Drink', 'Drink and nightlife'],
      sleep: ['Sleep'],
      stay_safe: ['Stay safe'],
      respect: ['Respect'],
      connect: ['Connect'],
      buy: ['Buy'],
    }),
    de: headingTable({
      understand: ['Hintergrund'],
      get_in: ['Anreise'],
      get_around: ['Mobilität'],
      see: ['Sehenswürdigkeiten'],
      do: ['Aktivitäten'],
      eat: ['Küche'],
      drink: ['Nachtleben'],
      sleep: ['Unterkunft'],
      stay_safe: ['Sicherheit'],
      respect: ['Respekt'],
      connect: ['Praktische Hinweise'],
      buy: ['Einkaufen'],
    }),
    fr: headingTable({
      understand: ['Comprendre'],
      get_in: ['Aller'],
      get_around: ['Circuler'],
      see: ['Voir'],
      do: ['Faire'],
      eat: ['Manger'],
      drink: ['Boire un verre / Sortir', 'Sortir', 'Prendre un verre'],
      sleep: ['Se loger'],
      stay_safe: ['Sécurité'],
      respect: ['Respecter'],
      connect: ['Communiquer'],
      buy: ['Acheter'],
    }),
    it: headingTable({
      understand: ['Da sapere'],
      get_in: ['Come arrivare'],
      get_around: ['Come spostarsi'],
      see: ['Cosa vedere'],
      do: ['Cosa fare'],
      eat: ['Dove mangiare', 'A tavola'],
      drink: ['Come divertirsi'],
      sleep: ['Dove alloggiare'],
      stay_safe: ['Sicurezza'],
      respect: ['Rispetta'],
      connect: ['Come restare in contatto'],
      buy: ['Acquisti'],
    }),
    es: headingTable({
      understand: ['Comprender', 'Entender'],
      get_in: ['Llegar', 'Cómo llegar'],
      get_around: ['Desplazarse', 'Moverse', 'Cómo moverse'],
      see: ['Ver', 'Qué ver'],
      do: ['Hacer', 'Qué hacer'],
      eat: ['Comer'],
      drink: ['Beber y salir', 'Salir', 'Beber'],
      sleep: ['Dormir'],
      stay_safe: ['Seguridad', 'Precauciones'],
      respect: ['Respetar'],
      connect: ['Mantenerse conectado', 'Mantenerse en contacto'],
      buy: ['Comprar'],
    }),
    pt: headingTable({
      understand: ['Entenda', 'Entender', 'Compreender'],
      get_in: ['Chegar', 'Como chegar'],
      get_around: ['Circular'],
      see: ['Veja', 'Ver'],
      do: ['Faça', 'Fazer'],
      eat: ['Coma', 'Comer'],
      drink: ['Beba e saia', 'Beber e sair'],
      sleep: ['Durma', 'Dormir'],
      stay_safe: ['Segurança'],
      respect: ['Respeite', 'Respeito'],
      connect: ['Mantenha contato', 'Manter contacto'],
      buy: ['Compre', 'Comprar'],
    }),
    nl: headingTable({
      understand: ['Begrijpen'],
      get_in: ['Aankomst'],
      get_around: ['Rondreizen', 'Vervoer'],
      see: ['Bezienswaardigheden', 'Zien'],
      do: ['Doen', 'Activiteiten'],
      eat: ['Eten'],
      drink: ['Uitgaan', 'Drinken'],
      sleep: ['Overnachten', 'Slapen'],
      stay_safe: ['Veiligheid'],
      respect: ['Respect'],
      buy: ['Winkelen', 'Kopen'],
    }),
  }),
);

/** `{{see|name=...|content=...}}` and friends: keep the listing's words, drop its plumbing. */
function listingText(template: string): string {
  const [kind = '', ...params] = template.slice(2, -2).split('|');
  if (!/^\s*(listing|see|do|buy|eat|drink|sleep|go)\s*$/i.test(kind)) return '';
  const value = (name: string) =>
    params
      .find((p) => p.trim().startsWith(name))
      ?.split('=')
      .slice(1)
      .join('=')
      .trim();
  return [value('name'), value('content')].filter(Boolean).join(': ');
}

/** The extracts are plain text already; this removes what occasionally slips through. */
export function stripWikitext(text: string): string {
  let out = text
    .replace(/<ref[^<>]*\/>/gi, '')
    .replace(/<ref[^<>]*>[^<]*<\/ref>/gi, '')
    // links before templates, whose parameters may contain them
    .replace(/\[\[(?:File|Image|Category):[^[\]]*\]\]/gi, '')
    .replace(/\[\[(?:[^[\]|]*\|)?([^[\]|]*)\]\]/g, '$1')
    .replace(/\[(?:https?:)?\/\/[^\s\]]+(?:\s+([^\]]*))?\]/g, '$1');
  // innermost first; a handful of passes covers any sane nesting
  for (let pass = 0; pass < 4 && out.includes('{{'); pass++) {
    out = out.replace(/\{\{[^{}]*\}\}/g, listingText);
  }
  return out
    .replace(/\{\||\|\}|^\s*[|!].*$/gm, '')
    .replace(/'{2,}/g, '')
    .replace(/__[A-Z]+__/g, '')
    .replace(/^[*#:;]+\s*/gm, '- ');
}

const HEADING_LINE = /^(={2,6})[ \t]*(.+?)[ \t]*\1[ \t]*$/;

export interface ParsedGuide {
  /** Text before the first heading. */
  lead: string;
  sections: Partial<Record<SectionKey, string>>;
  /** Where an article says which place it is about: lead, "Understand" and "Get in", less cut. */
  opening: string;
}

/** Splits an extract made with `explaintext=1&exsectionformat=wiki`. */
export function parseGuide(extract: string, lang: string): ParsedGuide {
  const headings = HEADINGS.get(lang);
  const lead: string[] = [];
  const bodies = new Map<SectionKey, string[]>();
  let current: string[] | undefined = lead;
  /** A sub-heading waits until there is text under it. */
  let pending: string | undefined;

  for (const line of extract.slice(0, ARTICLE_CHARS).split('\n')) {
    const trimmed = line.trim();
    const heading = trimmed.length <= HEADING_CHARS ? HEADING_LINE.exec(trimmed) : null;
    if (heading) {
      const [, marks = '', title = ''] = heading;
      if (marks.length === 2) {
        const key = headings?.get(foldWords(title));
        current = key === undefined ? undefined : (bodies.get(key) ?? []);
        if (key !== undefined && current) bodies.set(key, current);
        pending = undefined;
      } else {
        pending = title;
      }
    } else if (current && trimmed !== '') {
      if (pending !== undefined) current.push('', pending);
      pending = undefined;
      current.push(line);
    }
  }

  const clean = (lines: string[]) => {
    const text = stripWikitext(lines.join('\n').slice(0, SECTION_CHARS * 4));
    return truncate(plainText(text, SECTION_CHARS * 2, { lines: true }), SECTION_CHARS);
  };
  const sections: ParsedGuide['sections'] = {};
  for (const key of SECTION_KEYS) {
    const text = clean(bodies.get(key) ?? []);
    if (text) sections[key] = text;
  }
  const opening = [lead, bodies.get('understand') ?? [], bodies.get('get_in') ?? []]
    .map((lines) => lines.join('\n').slice(0, SECTION_CHARS * 3))
    .join('\n');
  return { lead: clean(lead), sections, opening };
}

/* ------------------------------------------------------------------ */
/* From a destination string to page titles                            */
/* ------------------------------------------------------------------ */

export interface Destination {
  /** As asked for, cleaned. */
  full: string;
  /** The part before the first comma. */
  primary: string;
  /** What narrows it down: region, state, country. Empty when there is none. */
  qualifiers: string[];
}

export function parseDestination(input: string): Destination | null {
  // characters MediaWiki does not allow in a title, among them the separator of the `titles` list
  const full = plainText(input.slice(0, 300).replace(/[#<>[\]{}|_]+/g, ' '), 200);
  const [primary, ...qualifiers] = full
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  // the last ones are kept: that is where the country is
  return primary ? { full, primary, qualifiers: qualifiers.slice(-4) } : null;
}

const US_STATES = new Map(
  Object.entries({
    AL: 'Alabama',
    AK: 'Alaska',
    AZ: 'Arizona',
    AR: 'Arkansas',
    CA: 'California',
    CO: 'Colorado',
    CT: 'Connecticut',
    DE: 'Delaware',
    FL: 'Florida',
    GA: 'Georgia',
    HI: 'Hawaii',
    ID: 'Idaho',
    IL: 'Illinois',
    IN: 'Indiana',
    IA: 'Iowa',
    KS: 'Kansas',
    KY: 'Kentucky',
    LA: 'Louisiana',
    ME: 'Maine',
    MD: 'Maryland',
    MA: 'Massachusetts',
    MI: 'Michigan',
    MN: 'Minnesota',
    MS: 'Mississippi',
    MO: 'Missouri',
    MT: 'Montana',
    NE: 'Nebraska',
    NV: 'Nevada',
    NH: 'New Hampshire',
    NJ: 'New Jersey',
    NM: 'New Mexico',
    NY: 'New York',
    NC: 'North Carolina',
    ND: 'North Dakota',
    OH: 'Ohio',
    OK: 'Oklahoma',
    OR: 'Oregon',
    PA: 'Pennsylvania',
    RI: 'Rhode Island',
    SC: 'South Carolina',
    SD: 'South Dakota',
    TN: 'Tennessee',
    TX: 'Texas',
    UT: 'Utah',
    VT: 'Vermont',
    VA: 'Virginia',
    WA: 'Washington',
    WV: 'West Virginia',
    WI: 'Wisconsin',
    WY: 'Wyoming',
  }),
);

/** After a comma, "tx" is a code as much as "TX". */
const asCode = (part: string) => (part.length === 2 ? part.toUpperCase() : part);
const stateName = (part: string) => US_STATES.get(asCode(part));
const expandState = (part: string) => stateName(part) ?? part;
const STATE_NAMES = new Set([...US_STATES.values()].map((name) => name.toLowerCase()));

/** Names the English edition files under another title. Only used when the qualifiers agree. */
const ENGLISH_TITLES = new Map([
  ['new york', { title: 'New York City', within: ['', 'ny', 'new york', 'usa', 'us', 'united states'] }],
  ['nyc', { title: 'New York City', within: ['', 'ny', 'new york', 'usa', 'us', 'united states'] }],
]);

/**
 * Titles to try, most specific first. `qualified` is false for the bare name of a destination that
 * came with qualifiers: that page may be about a more famous namesake, so it has to be checked.
 */
export function guideTitles(place: Destination, lang: string): { title: string; qualified: boolean }[] {
  const { full, primary, qualifiers } = place;
  const titles: { title: string; qualified: boolean }[] = [];
  const add = (title: string, qualified: boolean) => {
    if (!titles.some((t) => t.title === title)) titles.push({ title, qualified });
  };
  const alias = lang === 'en' ? ENGLISH_TITLES.get(foldWords(primary)) : undefined;
  if (alias && qualifiers.every((q) => alias.within.includes(foldWords(q)))) add(alias.title, true);
  if (qualifiers.length > 0) {
    add(full, true);
    for (const qualifier of qualifiers) add(`${primary} (${expandState(qualifier)})`, true);
  }
  add(primary, qualifiers.length === 0);
  return titles;
}

/** Other words an article uses for a country, keyed by its folded English name. */
const ALSO = new Map(
  (
    'argentina:argentine|australia:australian|austria:austrian|belgium:belgian|brazil:brazilian|' +
    'canada:canadian|china:chinese|colombia:colombian|croatia:croatian|cuba:cuban|czechia:czech|' +
    'denmark:danish|egypt:egyptian|finland:finnish|france:french|germany:german|greece:greek|' +
    'hungary:hungarian|iceland:icelandic|india:indian|indonesia:indonesian|ireland:irish|italy:italian|' +
    'japan:japanese|mexico:mexican|morocco:moroccan|netherlands:dutch,holland|norway:norwegian|' +
    'peru:peruvian|poland:polish|portugal:portuguese|russia:russian|south korea:korea,korean|' +
    'spain:spanish|sweden:swedish|switzerland:swiss|thailand:thai|turkiye:turkey,turkish|' +
    'united arab emirates:emirati,emirates|united kingdom:britain,british,england,scotland,wales|' +
    'united states:usa|vietnam:vietnamese'
  )
    .split('|')
    .map((entry) => {
      const [name = '', words = ''] = entry.split(':');
      return [name, words.split(',')] as const;
    }),
);

function countryName(code: string, lang: string): string | undefined {
  return new Intl.DisplayNames([lang], { type: 'region', fallback: 'none' }).of(code);
}

/** Everything that may stand for `qualifier` in an article written in `lang`. */
function spellings(qualifier: string, lang: string): string[] {
  // "CA" is California and Canada; either will do
  const code = asCode(qualifier);
  const codes = [countryCodeFor(qualifier), /^[A-Z]{2}$/.test(code) ? code : null];
  const names = [qualifier, stateName(qualifier)];
  for (const code of codes) {
    if (code) names.push(countryName(code, 'en'), countryName(code, lang));
  }
  return (
    names
      .map((name) => foldWords(name ?? ''))
      .flatMap((name) => [name, ...(ALSO.get(name) ?? [])])
      // "or", "in", "me" and "us" are words of their own; abbreviations are only ever expanded
      .filter((word) => word.length > 2)
  );
}

/**
 * Whether the article's opening speaks of what narrows the destination down. A US state has to be
 * named itself: "United States" would not tell the many towns of one name apart.
 */
export function mentionsQualifier(guide: ParsedGuide, qualifiers: string[], lang: string): boolean {
  const opening = ` ${foldWords(guide.opening)} `;
  const states = qualifiers.filter((q) => stateName(q) !== undefined || STATE_NAMES.has(q.toLowerCase()));
  return (states.length > 0 ? states : qualifiers).some((qualifier) =>
    spellings(qualifier, lang).some((word) => opening.includes(` ${word} `)),
  );
}
