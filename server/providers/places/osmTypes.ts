/** Our generic place types <-> OpenStreetMap tags, and readable labels for what comes back. */

export interface PlaceCategory {
  type: string;
  label: string;
  /** `key=value`; a feature with any of them belongs to the category. */
  tags: readonly string[];
  /** What else is worth finding under it: the best-known sights of a city are churches, squares and parks. */
  also?: readonly string[];
  /** What it has to serve, in the words of `cuisine` and `diet:*`: "ramen", "vegan". */
  serves?: readonly string[];
  /** How far a nearby search reaches when the caller gives no radius. */
  radiusMeters: number;
  /** Worth a walk: a nearby search puts the notable ones before the closest ones. */
  sight?: boolean;
  /** Nearby search keeps only features notable enough to have a Wikidata item. */
  notableOnly?: boolean;
  /** Features of this kind usually have no name. */
  unnamed?: boolean;
}

const category = (
  type: string,
  label: string,
  tags: string,
  radiusMeters = 2000,
  extra: Partial<PlaceCategory> = {},
): PlaceCategory => ({ type, label, tags: tags.split(' '), radiusMeters, ...extra });

const CITY = 6000;
const sight = { sight: true };
const notable = { sight: true, notableOnly: true };
const WELL_KNOWN =
  'amenity=place_of_worship amenity=fountain amenity=theatre amenity=arts_centre amenity=marketplace amenity=townhall ' +
  'tourism=gallery tourism=viewpoint tourism=zoo tourism=aquarium tourism=artwork historic=fort historic=memorial ' +
  'historic=temple place=square leisure=park leisure=garden leisure=stadium man_made=tower man_made=bridge';
const unnamed = { unnamed: true };

export const CATEGORIES: readonly PlaceCategory[] = [
  category('restaurant', 'Restaurant', 'amenity=restaurant'),
  category('cafe', 'Café', 'amenity=cafe'),
  category('bar', 'Bar', 'amenity=bar amenity=pub amenity=biergarten'),
  category('fast_food', 'Fast food', 'amenity=fast_food'),
  category('bakery', 'Bakery', 'shop=bakery'),
  category('ice_cream', 'Ice cream', 'amenity=ice_cream'),
  category('museum', 'Museum', 'tourism=museum', CITY, sight),
  category('gallery', 'Art gallery', 'tourism=gallery', CITY, sight),
  category('park', 'Park', 'leisure=park leisure=garden', 4000, sight),
  category('viewpoint', 'Viewpoint', 'tourism=viewpoint', CITY, sight),
  category(
    'attraction',
    'Attraction',
    'tourism=attraction tourism=museum historic=castle historic=monument historic=ruins historic=archaeological_site',
    CITY,
    { ...notable, also: WELL_KNOWN.split(' ') },
  ),
  category('church', 'Place of worship', 'amenity=place_of_worship', CITY, notable),
  category('castle', 'Castle', 'historic=castle', CITY, sight),
  category('beach', 'Beach', 'natural=beach', CITY, sight),
  category('zoo', 'Zoo', 'tourism=zoo', CITY, sight),
  category('market', 'Market', 'amenity=marketplace', 4000, sight),
  category('shopping', 'Shopping', 'shop=mall shop=department_store', 4000),
  category('book_store', 'Bookshop', 'shop=books'),
  category('theatre', 'Theatre', 'amenity=theatre', CITY),
  category('nightclub', 'Nightclub', 'amenity=nightclub', 4000),
  category('hotel', 'Hotel', 'tourism=hotel tourism=hostel tourism=guest_house'),
  category('supermarket', 'Supermarket', 'shop=supermarket', 1500),
  category('pharmacy', 'Pharmacy', 'amenity=pharmacy', 1500),
  category('atm', 'ATM', 'amenity=atm', 1000, unnamed),
  category('toilets', 'Toilets', 'amenity=toilets', 1000, unnamed),
  category('station', 'Station', 'railway=station amenity=bus_station public_transport=station', 3000),
  category('airport', 'Airport', 'aeroway=aerodrome', 50_000),
];

const ALIASES: Record<string, string> = {
  art_gallery: 'gallery',
  art_museum: 'museum',
  history_museum: 'museum',
  tourist_attraction: 'attraction',
  landmark: 'attraction',
  sight: 'attraction',
  historical_landmark: 'attraction',
  monument: 'attraction',
  temple: 'church',
  shrine: 'church',
  place_of_worship: 'church',
  lodging: 'hotel',
  hostel: 'hotel',
  guest_house: 'hotel',
  coffee: 'cafe',
  coffee_shop: 'cafe',
  pub: 'bar',
  garden: 'park',
  national_park: 'park',
  transit_station: 'station',
  train_station: 'station',
  public_bathroom: 'toilets',
  restroom: 'toilets',
  toilet: 'toilets',
  grocery: 'supermarket',
  grocery_store: 'supermarket',
  drugstore: 'pharmacy',
  shopping_mall: 'shopping',
  mall: 'shopping',
  night_club: 'nightclub',
};

export function categoryForType(type: string): PlaceCategory | undefined {
  const key = type.trim().toLowerCase().replace(/\s+/g, '_');
  const name = Object.hasOwn(ALIASES, key) ? ALIASES[key] : key;
  return CATEGORIES.find((c) => c.type === name);
}

const QUERY_WORDS = new Map<string, string>(
  Object.entries({
    restaurant: 'restaurant restaurants food eat eats dining dinner lunch eatery eateries',
    cafe: 'cafe cafes café cafés coffee breakfast brunch',
    bar: 'bar bars pub pubs nightlife drinks drink',
    bakery: 'bakery bakeries',
    ice_cream: 'gelato gelateria',
    museum: 'museum museums',
    gallery: 'gallery galleries',
    park: 'park parks garden gardens',
    viewpoint: 'viewpoint viewpoints view views panorama',
    attraction: 'attraction attractions sight sights sightseeing landmarks highlights monuments',
    market: 'market markets',
    church: 'church churches temple temples',
    castle: 'castle castles',
    beach: 'beach beaches',
    shopping: 'shopping mall malls',
    book_store: 'bookshop bookshops bookstore bookstores',
    hotel: 'hotel hotels hostel hostels accommodation lodging',
    supermarket: 'supermarket supermarkets grocery groceries',
    pharmacy: 'pharmacy pharmacies',
    atm: 'atm atms',
    toilets: 'toilet toilets restroom restrooms wc',
    station: 'station stations',
  }).flatMap(([type, list]) => list.split(' ').map((word) => [word, type] as const)),
);

/** Food that people ask for by name and OpenStreetMap lists under `cuisine`, in the singular. */
const CUISINES = new Set(
  'ramen sushi noodle dumpling curry pizza pasta burger steak barbecue seafood kebab falafel taco sandwich crepe tapas italian french spanish portuguese greek turkish lebanese moroccan ethiopian indian thai vietnamese chinese japanese korean mexican peruvian american german mediterranean asian'.split(
    ' ',
  ),
);
const DIETS = new Set('vegetarian vegan halal kosher'.split(' '));

/** What the word names that a restaurant can serve, as OpenStreetMap writes it. */
const servedAs = (word: string): string | undefined =>
  DIETS.has(word)
    ? word
    : [word, word.replace(/s$/, ''), word.replace(/es$/, '')].find((form) => CUISINES.has(form));

/** Whether a restaurant says that it serves all of this. */
export function doesServe(tags: Record<string, string>, wanted: readonly string[]): boolean {
  const cuisine = tags.cuisine ?? '';
  return wanted.every(
    (word) => cuisine.includes(word) || (DIETS.has(word) && /^(yes|only)$/.test(tags[`diet:${word}`] ?? '')),
  );
}

const FILLER = new Set(
  'the a an to of and or best top good great nice some local popular famous must things thing places place spots spot shops shop do see visit me art history what for'.split(
    ' ',
  ),
);

/** Lower case. A number is a word too: "Curry 36" is a name. */
const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** "Museums near the station" says where to look, as no name does. */
export const isPhrase = (query: string) => /\s(?:in|near|around)\s/i.test(query);

/** "best food in Trastevere, Rome": "best food", then "in", then "Trastevere, Rome". */
function splitWhere(query: string): [subject: string, relation?: string, where?: string] {
  const [, subject, relation, where] = /^(.*?)(?:,|\s(in|near|around)\s)(.*)$/is.exec(query) ?? [];
  return subject === undefined ? [query] : [subject, relation?.toLowerCase(), where?.trim()];
}

/** "near me", "in the old town", "in winter": what follows names no place to look up. */
const NOWHERE = new Set(
  'the a my our your this me us here now hotel stay accommodation apartment area neighborhood neighbourhood district city town village center centre downtown historic historical old station airport beach river sea coast day morning afternoon evening night winter spring summer autumn fall rain snow english'.split(
    ' ',
  ),
);

/**
 * The place that a query for a kind of place looks in or around: "Florence, Italy" for "museums in
 * Florence, Italy". `whole` when all of it counts, rather than what is close to its middle.
 */
export function whereInQuery(query: string): { place: string; whole: boolean } | undefined {
  const [, relation, where = ''] = splitWhere(query);
  // "in Rome in July", "near the Colosseum" (but The Hague keeps its article)
  const place = (where.split(/\s(?:in|near|around|for|with|during)\s/i)[0] ?? '').replace(/^the /, '');
  if (!wordsOf(place.split(',')[0] ?? '').some((word) => !NOWHERE.has(word))) return undefined;
  return { place, whole: relation !== 'near' && relation !== 'around' };
}

/**
 * The type a query asks for when it names a kind of place rather than a place: "museums",
 * "vegan food in Rome", "things to do near the station". Anything with another word is a name.
 */
export function categoryForQuery(query: string): PlaceCategory | undefined {
  const words = wordsOf(splitWhere(query)[0]);
  const types = new Set<string>();
  const serves = new Set<string>();
  for (const word of words) {
    const type = QUERY_WORDS.get(word);
    const served = servedAs(word);
    if (type) types.add(type);
    else if (served) serves.add(served);
    else if (!FILLER.has(word)) return undefined;
  }
  if (types.size > 1) return undefined;
  const sights = words.includes('things') || words.includes('see');
  const [type = serves.size > 0 ? 'restaurant' : sights ? 'attraction' : ''] = types;
  const category = categoryForType(type);
  if (!category || serves.size === 0) return category;
  const tags = type === 'restaurant' ? [...category.tags, 'amenity=fast_food'] : category.tags;
  return { ...category, tags, serves: [...serves] };
}

/** Keys that say what a feature is, most telling first. */
const PRIMARY_KEYS = [
  'amenity',
  'tourism',
  'historic',
  'shop',
  'leisure',
  'natural',
  'aeroway',
  'railway',
  'public_transport',
  'place',
  'man_made',
  'landuse',
  'building',
  'boundary',
  'highway',
];

/**
 * True of what people come for, but not the reason: the Statue of Liberty is a building, the Ancient
 * Agora a heath, and the main hall of a shrine the place where its neighbors meet in an emergency.
 */
const SAYS_LITTLE =
  /^((building|office|emergency|information|highway|junction|boundary|landuse|barrier|power|healthcare)=|tourism=(information|yes)$|historic=(yes|building)$|natural=(heath|scrub|wood|grassland|grass|tree)|railway=(abandoned|disused|razed|adjacent)|\w+=no$)/;

const ATTRACTION = 'tourism=attraction';

/**
 * The tag that says what a feature is to a traveler. `main` is the one a map service lists it under,
 * which with several to choose from is any of them.
 */
export function tellingTag(
  tags: Record<string, string>,
  main?: readonly [string, string],
): readonly [string, string] | undefined {
  const all = PRIMARY_KEYS.flatMap((key) => (tags[key] ? [[key, tags[key]] as const] : []));
  const telling = [...(main ? [main] : []), ...all].filter((tag) => !SAYS_LITTLE.test(tag.join('=')));
  if (main && telling[0] === main) return main;
  if (telling.length > 0) return telling.find((tag) => tag.join('=') !== ATTRACTION) ?? telling[0];
  if (tags.religion && (tags.building || tags.landuse)) return ['amenity', 'place_of_worship'];
  return all[0] ?? main;
}

const BUSINESS =
  /^(shop|office|craft|healthcare)=|^building=yes$|^tourism=(hotel|hostel|motel|guest_house|apartment|chalet)$|^amenity=(restaurant|cafe|bar|pub|biergarten|fast_food|food_court|ice_cream|nightclub|pharmacy|bank|bureau_de_change|money_transfer|car_rental|clinic|doctors|dentist|veterinary|school|kindergarten|driving_school|post_office)$/;

/** What there are many of, chains among them, rather than a sight that has its name to itself. */
export const isBusinessTag = (keyAndValue: string) => BUSINESS.test(keyAndValue);

/** What people go to for its own sake, and not a part of town, a way to get about or just a house. */
export const isSightTag = (keyAndValue: string) =>
  !BUSINESS.test(keyAndValue) &&
  !SAYS_LITTLE.test(keyAndValue) &&
  !/^(place=(?!square$)|railway=|public_transport=|aeroway=|amenity=(bus_station|ferry_terminal)$)/.test(
    keyAndValue,
  );

/** What has no door to close: squares, bridges, fountains, streets, and towns and their quarters. */
export const isOutdoorTag = (keyAndValue: string) =>
  /^(highway=|landuse=residential$|man_made=bridge$|amenity=fountain$|place=(square|city|town|village|hamlet|suburb|quarter|neighbourhood)$)/.test(
    keyAndValue,
  );

const WORSHIP: Record<string, string> = {
  christian: 'Church',
  buddhist: 'Temple',
  hindu: 'Temple',
  shinto: 'Shrine',
  muslim: 'Mosque',
  jewish: 'Synagogue',
};

const FOOD = new Set(['restaurant', 'cafe', 'fast_food', 'bakery', 'ice_cream', 'market']);

const titleCase = (text: string) => text.replaceAll('_', ' ').replace(/^\p{Ll}/u, (c) => c.toUpperCase());

/** Generic type, label and type tags of one OSM feature, from its primary `key=value`. */
export function describeTag(
  key: string,
  value: string,
  tags: Record<string, string> = {},
): { primaryType: string; label: string; types: string[] } {
  const tag = `${key}=${value}`;
  // the more specific category wins: a museum is a museum before it is an attraction
  const found = CATEGORIES.find((c) => c.tags.includes(tag));
  const isOldHouse = key === 'historic' && (value === 'yes' || value === 'building');
  const primaryType = found?.type ?? (isOldHouse ? 'historic_building' : value === 'yes' ? key : value);
  let label = found?.label ?? titleCase(primaryType);
  if (tag === 'amenity=place_of_worship') label = WORSHIP[tags.religion ?? ''] ?? label;
  // a town hall that people come to see is both
  const also = CATEGORIES.find((c) => tags.tourism && c.tags.includes(`tourism=${tags.tourism}`));
  const types = [
    primaryType,
    ...(FOOD.has(primaryType) ? ['food'] : []),
    tag,
    ...(also ? [also.type, `tourism=${tags.tourism}`] : []),
  ];
  return { primaryType, label, types: [...new Set(types)] };
}
