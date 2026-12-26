/**
 * What a place is to a traveler: the kind of stop it makes, how long such a visit usually takes and,
 * for a meal, its hour. One rule for the planner, searches, the assistant's cards, the map, imports
 * and Today, so that a place becomes the same stop whichever way it gets into a plan.
 */

import type { ActivityType, PlaceSummary } from '../schemas.ts';

/** Whole words in any script, also in the plural ("galleries"): "parking" is no park. */
const anyOf = (words: string) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${words.replace(/(?<=\w{2})y\b/g, '(?:y|ie)')})(?:e?s)?(?![\\p{L}\\p{N}])`,
    'iu',
  );

const EATING = anyOf(
  'restaurant|eatery|bistro|brasserie|trattoria|osteria|pizzeria|pizza|taverna|diner|deli|cafe|café|caffè|cafeteria|coffee|tea ?(?:house|room)|bakery|pastry|patisserie|pâtisserie|confectionery|ice cream|gelato|gelateria|dessert|do(?:ugh)?nut|bagel|juice|acai|sandwich|salad|hot dog|burger|kebab|noodle|pasta|food|steak ?house|ramen|sushi|tapas|snack bar|bar and grill|gastropub|brewpub|beer garden|biergarten|winery|vineyard|brewery|distillery|breakfast|brunch|lunch|dinner|supper|meal',
);
const CULTURE = anyOf(
  'museum|gallery|art|artwork|cultural|church|chapel|basilica|cathedral|abbey|monastery|convent|place of worship|temple|shrine|pagoda|mosque|synagogue|monument|memorial|statue|sculpture|tomb|mausoleum|catacomb|castle|ch[aâ]teau|palace|fort|fortress|citadel|ruin|archaeological site|historic|historical|(?<!movie )theat(?:er|re)|amphitheat(?:er|re)|opera|philharmonic|auditorium|concert hall|planetarium|observatory|library|tower|bridge|fountain|lighthouse|square|plaza|piazza|cemetery|old town|neighbou?rhood|tour',
);
const LEISURE = anyOf(
  'bath|onsen|hot spring|spa|sauna|hammam|massage|wellness|(?:theme|amusement|water|wildlife) park|zoo|aquarium|cinema|movie theat(?:er|re)|stadium|arena|bowling alley|playground|arcade|amusement cent(?:er|re)|ferris wheel|roller coaster|rink|karting|escape (?:room|game)|swimming pool|gym|fitness|yoga|sports? (?:cent(?:er|re)|complex|club)|golf course|ski resort|leisure',
);
const NATURE = anyOf(
  'park|garden(?! cent)|viewpoint|scenic|observation deck|beach|river|island|marina|harbou?r|hike|hiking|trail|lake|forest|woods|waterfall|wildlife|nature|natural|peak|mountain|volcano|cave|canyon|cliff',
);
const SHOPPING = anyOf(
  'shop|shopping|store|garden cent(?:er|re)|market|marketplace|supermarket|hypermarket|bazaar|souk|boutique|mall|bookshop|bookstore',
);
const NIGHTLIFE = anyOf(
  'bar|pub|night ?club|nightlife|jazz club|comedy club|karaoke|casino|cocktail|live music',
);
/** Places people need rather than visit. */
const ERRANDS = anyOf(
  'hotel|hostel|motel|inn|guest ?house|guest room|bed and breakfast|lodging|cottage|campground|camp ?site|(?:rv|mobile home) park|station|airport|aerodrome|terminal|park and ride|parking|hospital|pharmacy|drugstore|bank|atm|toilet|restroom|public bathroom|police',
);
/** Said of nearly everything a traveler looks at, so it decides only when nothing else does. */
const SIGHTS = anyOf('attraction|landmark|sight|sightseeing');

type Kinds = ReadonlyArray<readonly [ActivityType, RegExp]>;

/** What a provider calls a place: a museum with a restaurant in it is a museum. */
const OF_PLACES: Kinds = [
  ['custom', ERRANDS],
  ['culture', CULTURE],
  // somewhere to look around, though people eat there too
  ['shopping', anyOf('market|marketplace|bazaar|souk|food store')],
  ['food', EATING],
  ['nightlife', NIGHTLIFE],
  ['leisure', LEISURE],
  ['nature', NATURE],
  ['shopping', SHOPPING],
];

/** What a traveler calls something to do: dinner at the castle is a dinner. */
const OF_WORDS: Kinds = [
  ['food', EATING],
  ['leisure', LEISURE],
  ['culture', CULTURE],
  ['nature', NATURE],
  ['shopping', SHOPPING],
  ['nightlife', NIGHTLIFE],
  ['culture', SIGHTS],
];

/** Things to do that are no place. "Check out the castle" is no departure. */
const OF_PLANS: Kinds = [
  ['logistics', anyOf('check[- ]?in|check-?out|check out(?= of|$)|luggage')],
  ...OF_WORDS,
  ['transport', anyOf('flight|train|bus|ferry|transfer|taxi')],
  ['logistics', anyOf('hotel')],
  ['blocked', anyOf('nap|rest|free time|break|work|call|meeting')],
];

const kindIn = (text: string | undefined, kinds: Kinds): ActivityType | undefined => {
  const words = text?.replaceAll('_', ' ');
  return words ? kinds.find(([, pattern]) => pattern.test(words))?.[0] : undefined;
};

/** "Dinner near the castle" asks for a dinner; the rest says where. */
const asked = (said: string) => said.split(/,|\s(?:near|in|at|around|by|close to|next to|to|from)\s/i, 1)[0]!;

/** The kind of stop that typed words make ("Dinner with Anna", "Taxi to the museum"), where they say it. */
export const kindOfWords = (text: string): ActivityType | undefined =>
  kindIn(asked(text), OF_PLANS) ?? kindIn(text, OF_PLANS);

export type PlaceTypes = Pick<PlaceSummary, 'primaryType' | 'primaryTypeLabel' | 'types'>;

/** Besides what is called something to eat. */
const SERVING: Kinds = [
  ['food', EATING],
  ['food', anyOf('bar|pub')],
];

/**
 * The kind of stop a place makes, by what its provider calls it, else by the first of the `words`
 * that says it (what was searched for, its name): a coffee museum is a museum, also one found near
 * the lunch spot. Only whoever asks for a meal gets one wherever it is served: dinner in a pub or a
 * hotel is a dinner.
 */
export function kindOfPlace(
  place: PlaceTypes & Partial<Pick<PlaceSummary, 'name'>>,
  ...words: string[]
): ActivityType | undefined {
  const { primaryType, primaryTypeLabel, types = [], name } = place;
  const all = types.join(', ');
  const told = [primaryType, primaryTypeLabel, all];
  // a pub called The Old Bakery is a pub
  const wishes = words.filter((said) => said !== name).map((said) => kindIn(asked(said), OF_PLACES));
  const isMeal = wishes.find((kind) => kind !== undefined) === 'food';
  if (isMeal && told.some((text) => kindIn(text, SERVING))) return 'food';
  for (const text of told) {
    const kind = kindIn(text, OF_PLACES);
    if (kind) return kind;
  }
  if (told.some((text) => kindIn(text, [['culture', SIGHTS]]))) return 'culture';
  for (const text of words.flatMap((said) => [asked(said), said])) {
    const kind = kindIn(text, OF_WORDS);
    if (kind) return kind;
  }
  return undefined;
}

const MEALS: ReadonlyArray<{ named: RegExp; time: string; minutes: number }> = [
  { named: anyOf('breakfast'), time: '08:30', minutes: 45 },
  { named: anyOf('lunch'), time: '12:30', minutes: 60 },
  { named: anyOf('dinner|supper'), time: '19:30', minutes: 90 },
];

const USUAL: Partial<Record<ActivityType, number>> = {
  food: 75,
  culture: 90,
  leisure: 90,
  nightlife: 90,
};
const USUAL_OTHERWISE = 60;

/** Visits that take less than their kind usually does. */
const QUICK: ReadonlyArray<readonly [ActivityType, RegExp, number]> = [
  [
    'food',
    anyOf(
      'cafe|café|coffee|tea ?(?:house|room)|bakery|ice cream|gelato|gelateria|juice|do(?:ugh)?nut|bagel|fast food|hot dog|snack bar',
    ),
    30,
  ],
  ['nature', anyOf('viewpoint'), 30],
  ['nature', anyOf('(?<!national )park|garden'), 45],
  ['shopping', anyOf('supermarket|grocery|convenience'), 30],
  ['custom', anyOf('pharmacy|drugstore'), 15],
  ['custom', anyOf('atm|toilet|restroom|public bathroom'), 10],
];

export interface Visit {
  type: ActivityType;
  durationMinutes: number;
  /** For a meal that was asked for by name. */
  time?: string;
}

/** How a visit usually goes. The first of the `words` that names a meal says which one it is. */
export function visitOf(type: ActivityType, place: PlaceTypes = {}, ...words: string[]): Visit {
  const subjects = words.map(asked);
  for (const subject of type === 'food' ? subjects : []) {
    const meal = MEALS.find(({ named }) => named.test(subject));
    if (meal) return { type, time: meal.time, durationMinutes: meal.minutes };
  }
  // a coffee is a coffee, also in a restaurant
  const called = [...subjects, place.primaryType, place.primaryTypeLabel].join(', ').replaceAll('_', ' ');
  const quick = QUICK.find(([kind, named]) => kind === type && named.test(called));
  return { type, durationMinutes: quick?.[2] ?? USUAL[type] ?? USUAL_OTHERWISE };
}
