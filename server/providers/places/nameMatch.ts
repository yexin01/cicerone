/**
 * How likely the place asked for and a place found on a map are the same, going by their names. Used
 * to reject the look-alikes a fuzzy search returns: a wrong match is worse than an unverified stop.
 *
 * A name is made of what kind of place it is ("Bridge", "Ponte"), of where it is ("of Milan") and of
 * the words that tell it from all others of its kind there. Kinds are compared across languages, and
 * a word that only one of the two names has makes them less alike.
 */

/** Scores at or above this are accepted as the same place. */
export const SAME_PLACE = 0.6;
/** From here on both say the same, save for the kind of place or the town: "Uffizi" and "Uffizi Gallery". */
export const SAME_NAME = 0.9;

const MAX_CHARS = 120;

const LETTERS: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ł: 'l', ı: 'i' };

const setOf = (...lines: string[]) => new Set(lines.join(' ').split(' '));

/** Words that say nothing about which place it is, including the verbs of an itinerary title. */
const FILLERS = setOf(
  'the a an of and at in on to by for with from',
  'il lo la le gli l un una di del della delle degli dei dell da al alla nel con',
  'de du des les el los las y et und der die das den am im zum zur do dos o os e het een van',
  'visit explore lunch dinner breakfast stroll walk see discover morning evening',
  'national nacional nazionale nationale royal real reale royale antica antico center centre centro company',
);

/** What a place is, as its name says it in the languages of popular destinations. */
const KINDS = {
  lodging: 'hotel hotels hostel hostal albergo pension guesthouse inn motel ryokan apartment apartments',
  food:
    'restaurant ristorante restaurante trattoria osteria pizzeria pizza taverna tavern cafe caffe coffee bar ' +
    'bistro brasserie bakery boulangerie patisserie pasticceria panificio forno salumeria enoteca gelateria ' +
    'cantina taqueria cervejaria cerveceria birreria brewery brauhaus pub eetcafe gasthaus izakaya ramen ' +
    'sushi diner deli delicatessen grill kitchen cucina eatery food',
  museum:
    'museum museums musee musees museo musei museu museet muzeum gallery galleries galleria gallerie galerie ' +
    'galeria pinacoteca pinakothek',
  church:
    'church chiesa iglesia eglise igreja kirche kerk kirke kyrka kostel kosciol crkva basilica basilique basilika ' +
    'chapel chapels cappella cappelle capilla capillas chapelle chapelles kapelle',
  cathedral: 'cathedral cathedrale cattedrale catedral kathedrale katedrala duomo dom',
  baptistery: 'baptistery battistero baptisterium baptistere baptisterio',
  abbey:
    'abbey abbaye abbazia abadia abtei monastery monastero monasterio mosteiro monastere monestir kloster klaster ' +
    'convent convento couvent',
  temple: 'temple temples tempio templo tempel shrine shrines jinja jingu taisha',
  mosque: 'mosque mosquee moschea mezquita moschee camii cami masjid',
  synagogue: 'synagogue synagoge sinagoga',
  castle:
    'castle castello castel castillo castelo castell chateau schloss kasteel palace palazzo palacio palais paleis ' +
    'palau palac sarayi hrad zamek dvorac slott fort fortress fortezza fortaleza forteresse festung kalesi citadel ' +
    'cittadella ciudadela',
  park: 'park parco parque parc parki garden gardens giardino giardini jardin jardins jardim garten bahcesi villa',
  market: 'market mercato mercado mercat marche markt bazaar bazar carsisi pazari',
  square: 'square piazza plaza place praca platz plein namesti rynek trg meydani plateia platia',
  street:
    'street road avenue boulevard lane quai via viale corso rua rue calle carrer strasse straat gata gatan gade ' +
    'ulica ulice utca caddesi sokagi dori passeig paseo promenade allee alley path way highway',
  bridge: 'bridge ponte puente pont brucke brug most koprusu',
  tower: 'tower torre tour turm toren campanile kulesi',
  gate: 'gate porta puerta porte kapisi',
  fountain: 'fountain fontana fuente fontaine font brunnen fonte',
  forum: 'forum foro',
  baths: 'baths terme therme thermes termas onsen hamami hammam',
  catacombs: 'catacomb catacombs catacombe catacombes catacumbas katakomben',
  hall: 'hall',
  house: 'house casa maison haus huis',
  theatre: 'theatre theater teatro teatre teatr opera oper',
  library: 'library biblioteca bibliotheque bibliothek bibliotheek',
  beach: 'beach playa platja spiaggia plage strand praia plaji',
  hill: 'hill mount mountain monte mont montagna colle collina colline colina cerro peak pico vrch kopec tepesi',
  lake: 'lake lago lac',
  island: 'island isola isla ile insel ilha',
  cemetery: 'cemetery cimitero cimetiere cementerio cemiterio friedhof',
  district: 'district quarter neighborhood neighbourhood area suburb quartier quartiere barrio bairro rione',
  zoo: 'zoo',
  stadium: 'stadium stadion stadio estadio',
  station:
    'station stazione estacion estacao gare bahnhof terminal terminus airport aeroporto aeropuerto aeroport ' +
    'flughafen metro subway underground port harbour pier ferry funicular tram',
  school: 'school scuola escuela ecole schule university universita universidad college kindergarten',
};
type Kind = keyof typeof KINDS;

const KIND_OF = new Map(
  Object.entries(KINDS).flatMap(([kind, words]) => words.split(' ').map((word) => [word, kind as Kind])),
);
const WORSHIP: Kind[] = ['church', 'cathedral', 'baptistery', 'abbey', 'temple', 'mosque', 'synagogue'];
/** The map tells all places of worship by one tag, and that something is a museum rather than what it was. */
const TAGGED_AS: Partial<Record<Kind, Kind[]>> = {
  church: WORSHIP,
  museum: [...WORSHIP, 'castle', 'house', 'tower'],
};
/** Palaces and houses are often museums, and any place may be spoken of as its district. */
const MUSEUM_IN: Kind[] = ['museum', 'castle', 'house'];
const SAYS_LITTLE: Kind[] = ['museum', 'district'];
/** These are named after the sights and towns around them, so the kind has to be said. */
const NAMED_AFTER: Kind[] = ['lodging', 'school', 'station'];

/** A shop, ticket office or bus stop named after a sight is not the sight. */
const ANCILLARY = setOf(
  'shop store souvenir souvenirs gift bookshop ticket tickets biglietteria office parking garage toilet toilets',
  'wc entrance exit corner kiosk atm locker lockers cloakroom metro subway bus tram stop',
);

/** Marks written over or under a letter that a name is often written without. */
const ACCENTS = /[\u0300-\u036f\u0591-\u05c7\u064b-\u065f\u0670]/g;

/** Lower case, without accents and punctuation. */
export function normalizeName(text: string): string {
  return (
    text
      .slice(0, MAX_CHARS)
      .normalize('NFKD')
      .replace(ACCENTS, '')
      // Hangul was taken apart into letters, and other scripts write their vowels as marks
      .normalize('NFC')
      .toLowerCase()
      .replace(/[ßæœøđłı]/g, (c) => LETTERS[c] ?? c)
      .replace(/['’`]s\b/g, 's')
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
      .trim()
  );
}

/** Words written in several ways that `sameWord` cannot tell are one: "saint", and towns with an English name. */
const SAME_WORDS = new Map(
  (
    'san=st,santa,santo,sant,saint,sankt,sao florence=firenze rome=roma venice=venezia naples=napoli ' +
    'turin=torino genoa=genova padua=padova mantua=mantova tuscany=toscana sicily=sicilia cologne=koln ' +
    'munich=munchen vienna=wien prague=praha warsaw=warszawa cracow=krakow athens=athina brussels=bruxelles,brussel ' +
    'bruges=brugge ghent=gent,gand antwerp=antwerpen copenhagen=kobenhavn geneva=geneve,genf lucerne=luzern ' +
    'lisbon=lisboa seville=sevilla belgrade=beograd bucharest=bucuresti moscow=moskva'
  )
    .split(' ')
    .flatMap((group) => {
      const [word = '', others = ''] = group.split('=');
      return others.split(',').map((other) => [other, word] as const);
    }),
);

const wordsOf = (text: string) =>
  normalizeName(text)
    .split(' ')
    .filter(Boolean)
    .map((word) => SAME_WORDS.get(word) ?? word);

/** Length of the longest common subsequence. */
function commonLength(a: string, b: string): number {
  const row = new Array<number>(b.length + 1).fill(0);
  for (let i = 0; i < a.length; i++) {
    let before = 0;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j] ?? 0;
      row[j] = a[i] === b[j - 1] ? before + 1 : Math.max(above, row[j - 1] ?? 0);
      before = above;
    }
  }
  return row[b.length] ?? 0;
}

const firstLetter = (word: string) => (word.startsWith('k') ? 'c' : word[0]);

/**
 * Whether two words are the same word: equal, an inflection ("Roman", "Romanum"), or for long words
 * a close spelling ("Colosseo", "Colosseum"). Short words must be equal: "Mario" is not "Maria". So
 * must numbers and the first letter: Kinkaku-ji is not Ginkaku-ji.
 */
function sameWord(a: string, b: string): number {
  if (a === b) return 1;
  if (/\p{N}/u.test(a + b) || firstLetter(a) !== firstLetter(b)) return 0;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 5 && long.startsWith(short)) return short.length / long.length;
  if (short.length < 6) return 0;
  // Luciano is not Luciana either
  if (a.slice(0, -1) === b.slice(0, -1) && /[ao]$/.test(a) && /[ao]$/.test(b)) return 0;
  const ratio = (2 * commonLength(a, b)) / (a.length + b.length);
  return ratio >= 0.75 ? ratio : 0;
}

/** A kind of place that somebody misspelled: "Vatican Musuem". */
const isNearlyKind = (word: string) =>
  word.length >= 6 &&
  [...KIND_OF.keys()].some(
    (kind) => kind.length >= 6 && (2 * commonLength(word, kind)) / (word.length + kind.length) >= 0.8,
  );

const length = (list: readonly string[]) => list.reduce((sum, word) => sum + word.length, 0);

/** Both sides of "La Pedrera - Casa Milà": a name and a second one, or a branch. "(...)" is a remark. */
const partsOf = (name: string) =>
  name
    .replace(/\s*[([][^)\]]*(?:[)\]]|$)/g, ' ')
    .split(/\s+[-–—/|]\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
const mainPart = (name: string) => partsOf(name)[0] ?? name;

/** How alike the words are that tell a place from others. `areas` are the words of where it is. */
function compareWords(wanted: string[], found: string[], areas: string[]): number {
  if (wanted.join('') === found.join('')) return 1;
  const isArea = (word: string) => areas.some((area) => sameWord(area, word) > 0);
  const extra = [...found];
  const missing: string[] = [];
  let [alike, paired] = [0, 0];
  for (const word of wanted) {
    const scores = extra.map((other) => sameWord(word, other));
    const score = Math.max(0, ...scores);
    if (score === 0) missing.push(word);
    else {
      extra.splice(scores.indexOf(score), 1);
      alike += (isArea(word) ? 1 : score) * word.length;
      paired += word.length;
    }
  }
  const more = extra.filter((word) => !isArea(word));
  // each has a word of its own: "Old Town Hall" and "New Town Hall"
  if (missing.length > 0 && more.length > 0) return 0;
  const unsaid = missing.filter((word) => !isArea(word) && !isNearlyKind(word));
  if (more.length === 0 && unsaid.length === 0) return paired > 0 ? alike / paired : 1;
  if (unsaid.length > 0 && extra.length > 0) return 0;
  // it was asked for as more than it is: "Key West" is not "West"
  if (unsaid.length > 0) return (0.85 * alike) / (alike + length(unsaid));
  // "the cathedral" is not one that has a name; but an official name says more: "Museo del Prado"
  return wanted.every(isArea) ? 0 : 0.4 + (0.6 * alike) / (alike + length(more));
}

interface Known {
  /** What the map says it is, such as `restaurant` or `highway=pedestrian`. */
  types?: readonly string[];
  /** Names of the areas it lies in. */
  areas?: readonly (string | undefined)[];
  /** A shop or the like, where the second part of a name says which branch it is or what it is next to. */
  isBusiness?: boolean;
}

const kindsIn = (list: readonly string[]) => new Set(list.flatMap((word) => KIND_OF.get(word) ?? []));

/** What a name says it stands on or in, after what tells it apart: "San Miniato al Monte" is no hill. */
function kindsAround(words: readonly string[]): Set<Kind> {
  const telling = words.findIndex((word) => !FILLERS.has(word) && !KIND_OF.has(word));
  return kindsIn(words.filter((_, i) => telling >= 0 && i > telling && FILLERS.has(words[i - 1] ?? '')));
}

/**
 * The words of a name that a map in another language has as well: "Pitti" of "Pitti Palace". Nothing
 * when all of them are, or none.
 */
export function tellingWords(name: string, areas: readonly (string | undefined)[] = []): string | undefined {
  const known = new Set(areas.flatMap((area) => (area ? wordsOf(area) : [])));
  const all = normalizeName(name).split(' ');
  const telling = all.filter(
    (word) => !FILLERS.has(word) && !KIND_OF.has(word) && !known.has(SAME_WORDS.get(word) ?? word),
  );
  return telling.length > 0 && telling.length < all.length ? telling.join(' ') : undefined;
}

/** Whether a name says that it is one of these: "Shibuya Station", "Gare du Nord". */
export const isCalled = (name: string, ...kinds: Kind[]) =>
  kinds.some((kind) => kindsIn(wordsOf(name)).has(kind));

/** How well the kinds of place go together, from 0 to 1. `tagged` is what the map says, if it was asked. */
function compareKinds(wanted: Set<Kind>, named: Set<Kind>, tagged?: Set<Kind>): number {
  const tags = [...(tagged ?? [])].flatMap((kind) => [kind, ...(TAGGED_AS[kind] ?? [])]);
  const found = new Set([...named, ...tags]);
  if (wanted.size === 0) return NAMED_AFTER.some((kind) => found.has(kind)) ? 0.5 : 1;
  if (found.size === 0) {
    // no restaurant or hotel is on the map as anything else; other kinds may be said in a language
    // that is not listed here
    const isTold = NAMED_AFTER.some((kind) => wanted.has(kind)) || (tagged && wanted.has('food'));
    return isTold ? 0.5 : 0.7;
  }
  const goTogether = (a: Kind, b: Kind) => a === b || (MUSEUM_IN.includes(a) && MUSEUM_IN.includes(b));
  if (![...wanted].some((a) => [...found].some((b) => goTogether(a, b)))) return 0.5;
  // "Central Park" and "Central Park Zoo"
  const more = (these: Set<Kind>, those: Set<Kind>) =>
    those.size > 0 && [...these].some((kind) => !those.has(kind) && !SAYS_LITTLE.includes(kind));
  return more(wanted, found) || more(named, wanted) ? 0.6 : 1;
}

/** 0 (unrelated) to 1 (same name). */
export function nameSimilarity(wanted: string, found: string, known: Known = {}): number {
  const [a, b] = [wordsOf(wanted), wordsOf(found)];
  if (a.length === 0 || b.length === 0) return 0;
  const told = (list: string[]) => {
    const kept = list.filter((word) => !FILLERS.has(word));
    return kept.length > 0 ? kept : list;
  };
  if (told(a).join('') === told(b).join('')) return 1;

  const distinctive = (list: string[]) => told(list).filter((word) => !KIND_OF.has(word));
  const areas = (known.areas ?? []).flatMap((area) => (area ? told(wordsOf(area)) : []));
  const tagged = known.types && kindsIn(known.types.flatMap((type) => type.split('=')));
  const parts = partsOf(found);
  const kinds = new Set([...kindsIn(b), ...(tagged ?? [])]);
  const isBusiness = known.isBusiness ?? (kinds.has('lodging') || kinds.has('food'));
  const main = wordsOf(mainPart(wanted));
  // a sight can have two names
  const theirs = isBusiness ? parts.slice(0, 1) : parts;
  const pairs = [[a, b], ...theirs.map((part) => [main, wordsOf(part)])];
  const names = pairs.map(([mine = [], theirs = []]) =>
    compareWords(distinctive(mine), distinctive(theirs), areas),
  );

  const around = [a, b].map(kindsAround);
  const kindsOf = (words: string[]) =>
    new Set([...kindsIn(words)].filter((kind) => !around.every((kinds) => kinds.has(kind))));
  let score = Math.min(0.95, Math.max(...names)) * compareKinds(kindsOf(a), kindsOf(b), tagged);
  const extra = (from: string[], other: string[]) =>
    from.some((word) => ANCILLARY.has(word) && !other.includes(word));
  if (extra(a, b) || extra(b, a)) score *= 0.6;
  return score;
}

/** In a title these are what one does there: a "guided tour" is no tower, and a "quick stop" no bus stop. */
const DONE_THERE = setOf('tour tours stop');

/**
 * Whether the title of a stop names the place, whatever it says besides: "Colosseo di notte" names the
 * Colosseum. "Hotel Colosseum" and "Coffee near the Pantheon" name something else.
 */
export function isNamedIn(title: string, place: string): boolean {
  if (nameSimilarity(title, place) >= SAME_PLACE) return true;
  const known = wordsOf(mainPart(place));
  const telling = known.filter((word) => !FILLERS.has(word) && !KIND_OF.has(word));
  if (telling.length === 0) return false;
  const kinds = kindsIn(known);
  return title.split(/\s+(?:and|&|\+)\s+|\s*[,;:()[\]/|–—]\s*|\s+-\s+/i).some((part) => {
    const said = wordsOf(part);
    const isElse = (word: string) => {
      if (DONE_THERE.has(word) || known.includes(word)) return false;
      const kind = KIND_OF.get(word);
      return ANCILLARY.has(word) || (kind !== undefined && !SAYS_LITTLE.includes(kind) && !kinds.has(kind));
    };
    return telling.every((word) => said.some((other) => sameWord(word, other) > 0)) && !said.some(isElse);
  });
}

/** Which of the names a place is known by comes closest to `name`. The first one wins a tie. */
export function closestName(
  name: string,
  candidates: readonly (string | undefined)[],
  known?: Known,
): { name?: string; score: number } {
  let best: { name?: string; score: number } = { score: 0 };
  for (const candidate of candidates) {
    const score = candidate ? nameSimilarity(name, candidate, known) : 0;
    if (score > best.score) best = { name: candidate, score };
  }
  return best;
}
