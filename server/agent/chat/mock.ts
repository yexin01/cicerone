/**
 * The scripted chat agent of demo mode. Trigger words pick the same tools a model would call, with
 * the trip read from the system prompt, so every kind of chat event can be tried without a key.
 */
import { addDays, dayOfWeek, formatDate, normalizeTime } from '../../../shared/engine/time.ts';
import type { MockAgentHandler, MockHandlers } from '../../providers/llm/mock.ts';
import { chunks } from '../payload.ts';
import { nameWords, oneLine, words } from './text.ts';
import type { DayWeather } from './tools/weather.ts';
import { BY_MODE, readTripView, type ViewedStop, type ViewedTrip } from './trip.ts';

type Outcome = Record<string, unknown>;
type Day = ViewedTrip['days'][number];

interface Scene {
  text: string;
  trip: ViewedTrip;
  /** The day the traveler named or is looking at. */
  day?: Day;
  namedDay: boolean;
  today: string;
  has: (tool: string) => boolean;
  call: (name: string, args: unknown) => Promise<Outcome>;
}

interface Found {
  handle: string;
  label: string;
}

const failed = (result: Outcome) => typeof result.error === 'string';

async function lookup(scene: Scene, query: string, near?: string): Promise<Found[]> {
  const result = await scene.call('lookup_places', {
    queries: [oneLine(query, 200) || 'sights'],
    ...(near ? { near } : {}),
  });
  const groups = (result.results ?? []) as { places: Found[] }[];
  return groups.flatMap((group) => group.places);
}

const stops = (trip: ViewedTrip) => trip.days.flatMap((day) => day.stops.map((stop) => ({ ...stop, day })));

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'];
const POSITIONED = /\b(first|second|third|fourth|fifth|sixth|last)\s+(?:stop|activity|thing|one|place)\b/i;

/** The stop a phrase names or counts to ("the last stop"), if any. */
function namedStop(scene: Scene, phrase: string) {
  const position = POSITIONED.exec(phrase)?.[1]?.toLowerCase();
  if (position && scene.day) {
    const visits = scene.day.stops.filter((s) => !['logistics', 'transport', 'blocked'].includes(s.type));
    const stop = position === 'last' ? visits.at(-1) : visits[ORDINALS.indexOf(position)];
    return stop && { ...stop, day: scene.day };
  }
  const said = new Set(words(phrase));
  const city = scene.trip.destination ? [scene.trip.destination] : [];
  const scored = stops(scene.trip).map((stop) => {
    const wanted = nameWords(stop.title, city);
    return { stop, score: wanted.filter((word) => said.has(word)).length / (wanted.length || 1) };
  });
  const best = scored.toSorted((a, b) => b.score - a.score)[0];
  return best && best.score >= 0.5 ? best.stop : undefined;
}

/** A stop that can be dropped: not locked or must-visit, not a journey, preferably not a meal. */
function looseStop(day: Day | undefined): ViewedStop | undefined {
  const movable = (day?.stops ?? []).filter(
    (s) => !s.isLocked && !s.isMandatory && !['logistics', 'transport', 'blocked'].includes(s.type),
  );
  return movable.findLast((s) => s.type !== 'food') ?? movable.at(-1);
}

/* Preferences --------------------------------------------------------------------------------- */

const DIET =
  /\b(?:i am|i'm|we are|we're)\s+(?:a\s+|an\s+)?(vegetarian|vegan|pescatarian|gluten[- ]free|lactose[- ]intolerant|allergic[^,.;!?]*)/i;
const TASTE =
  /\b(?:i|we)\s+(?:really\s+)?(love|like|enjoy|prefer|hate|dislike|don't like|do not like|can't stand)\s+([^,.;!?]+)/i;
const REMEMBER = /\bremember\s+(?:that\s+)?([^.;!?]{3,})/i;

export function statedPreference(text: string): { text: string; kind: string } | undefined {
  const diet = DIET.exec(text)?.[1];
  if (diet) return { text: `Is ${diet.toLowerCase()}`, kind: 'constraint' };
  const [, verb = '', thing = ''] = TASTE.exec(text) ?? [];
  if (thing) {
    const negative = /hate|dislike|not like|don't|can't/i.test(verb);
    return {
      text: `${negative ? 'Dislikes' : 'Likes'} ${thing.trim()}`,
      kind: negative ? 'dislike' : 'like',
    };
  }
  const fact = REMEMBER.exec(text)?.[1];
  return fact ? { text: fact.trim(), kind: 'fact' } : undefined;
}

/* Intents -------------------------------------------------------------------------------------- */

async function research(scene: Scene): Promise<string> {
  const result = await scene.call('web_research', { question: oneLine(scene.text, 300) });
  if (result.shown === true) {
    return 'This is the demo’s stand-in for a web search: nothing was looked up. The sample answer is above.';
  }
  if (typeof result.results === 'string') {
    return 'I searched the web and listed what I found. Please confirm the details on those pages.';
  }
  return 'I cannot check the web right now, so please confirm this locally.';
}

async function weather(scene: Scene): Promise<string> {
  const result = await scene.call('weather', scene.namedDay && scene.day ? { date: scene.day.date } : {});
  const { days: [first] = [], unit } = result as { days?: DayWeather[]; unit?: string };
  if (!first) return 'I could not get the weather for that.';
  const typical = first.kind === 'climate' ? 'Typically' : 'The forecast says';
  return `${typical} ${first.condition.replaceAll('_', ' ')} and about ${first.tempMax}${unit} on ${said(first.date)}.`;
}

/** An argument for `travel_time`: a stop, the hotel, or whatever a lookup finds. */
async function endpoint(scene: Scene, phrase: string): Promise<string | undefined> {
  if (/\b(hotel|accommodation|my stay|apartment)\b/i.test(phrase)) return 'accommodation';
  if (/\b(here|me|my location)\b/i.test(phrase)) return 'user';
  const stop = namedStop(scene, phrase);
  if (stop) return stop.id;
  return (await lookup(scene, phrase))[0]?.handle;
}

async function travelTime(scene: Scene): Promise<string> {
  const [, from, to] = /\bfrom\s+(.+?)\s+to\s+([^?.!]+)/i.exec(scene.text) ?? [];
  const [first, second] = scene.day?.stops ?? [];
  const a = from ? await endpoint(scene, from) : first?.id;
  const b = to ? await endpoint(scene, to) : second?.id;
  if (!a || !b) return 'Tell me the two places, as in "from my hotel to the first stop".';
  let result = await scene.call('travel_time', { from: a, to: b });
  // what a model does when the hotel has no known position: look it up and ask again
  if (failed(result) && a === 'accommodation' && scene.trip.stay) {
    const [hotel] = await lookup(scene, scene.trip.stay);
    if (hotel) result = await scene.call('travel_time', { from: hotel.handle, to: b });
  }
  if (failed(result)) return 'I could not work out that journey.';
  const options = result.options as { mode: keyof typeof BY_MODE; minutes: number }[];
  const list = options.map((o) => `${o.minutes} min ${BY_MODE[o.mode]}`).join(', ');
  return `From ${String(result.from)} to ${String(result.to)}: ${list}.`;
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** "Saturday, March 6": how a date is said, not how it is stored. */
const said = (date: string): string =>
  formatDate(date, 'en-US', { weekday: 'long', month: 'long', day: 'numeric' });

/** The date a weekday name, "today" or "tomorrow" means: a day of the trip first, else the next one. */
function saidDate(scene: Scene): string | undefined {
  const text = scene.text.toLowerCase();
  const weekday = WEEKDAYS.findIndex((name) => new RegExp(`\\b${name}\\b`).test(text));
  if (weekday >= 0) {
    const planned = scene.trip.days.find((d) => d.date && dayOfWeek(d.date) === weekday);
    return planned?.date ?? addDays(scene.today, (weekday - dayOfWeek(scene.today) + 7) % 7);
  }
  if (/\btomorrow\b/.test(text)) return addDays(scene.today, 1);
  return /\btoday\b/.test(text) ? scene.today : undefined;
}

async function opening(scene: Scene): Promise<string> {
  const asked =
    /\b(?:is|are|will)\s+(.+?)\s+(?:be\s+)?(?:open|closed)\b/i.exec(scene.text)?.[1] ??
    /\bopening (?:hours|times)\s+(?:of|for)\s+([^?.!]+)/i.exec(scene.text)?.[1];
  const phrase = asked && !/^(it|this|that|they|there)$/i.test(asked) ? asked : undefined;
  const selected = stops(scene.trip).find((s) => s.id === scene.trip.selectedActivityId);
  const stop = phrase
    ? namedStop(scene, phrase)
    : (selected ?? stops(scene.trip).find((s) => s.day === scene.day));
  const date =
    saidDate(scene) ??
    (scene.namedDay ? scene.day?.date : undefined) ??
    stop?.day?.date ??
    scene.day?.date ??
    scene.today;

  let target: { activityId: string } | { placeId: string } | undefined = stop && { activityId: stop.id };
  if (!target && phrase) {
    const [place] = await lookup(scene, phrase);
    target = place && { placeId: place.handle };
  }
  if (!target) return 'Which place should I check?';

  const result = await scene.call('check_opening', { ...target, date });
  if (failed(result)) return `I could not check that. ${String(result.error)}`;
  const name = String(result.place);
  if (result.open === 'unknown')
    return `I do not have opening hours for ${name}, so please check before you go.`;
  const hours = typeof result.hoursForDay === 'string' ? ` Hours that day: ${result.hoursForDay}.` : '';
  return `${name} is ${result.open ? 'open' : 'closed'} on ${said(date)}.${hours}`;
}

async function guide(scene: Scene): Promise<string> {
  const destination = scene.trip.destination ? undefined : /\bin\s+(\p{Lu}[\p{L} ]+)/u.exec(scene.text)?.[1];
  if (!scene.trip.destination && !destination) return 'Which city do you mean?';
  const result = await scene.call('guide', {
    topic: oneLine(scene.text, 100),
    ...(destination ? { destination: destination.trim() } : {}),
  });
  if (failed(result)) return 'I could not find a travel guide for that.';
  const sections = (result.sections as string[]).join(' and ');
  return `The travel guide covers this under ${sections}. I linked it as a source.`;
}

/** Asks for a proposal and says what happened to it. */
async function propose(scene: Scene, summary: string, ...ops: unknown[]): Promise<string> {
  const draft = () => scene.call('propose_changes', { summary, ops });
  const first = await draft();
  // the script has no better time to offer
  const isShut = Array.isArray(first.closed);
  const result = isShut ? await draft() : first;
  if (result.proposed === true) {
    const but = isShut ? ` ${String(first.reason)}` : '';
    return `I drafted this: ${summary}.${but} Apply it if you like it.`;
  }
  return typeof result.reason === 'string'
    ? `I could not propose that. ${result.reason}`
    : 'I could not put that change together.';
}

async function lighten(scene: Scene): Promise<string> {
  const target = looseStop(scene.day);
  if (!target || !scene.day) return 'Nothing on that day can be dropped; its stops are locked.';
  return propose(scene, `Remove ${target.title} from day ${scene.day.dayNumber}`, {
    op: 'remove_activity',
    activityId: target.id,
  });
}

const MEALS: [RegExp, string, string][] = [
  [/\bbreakfast\b/i, 'Breakfast', '09:00'],
  [/\blunch\b/i, 'Lunch', '13:00'],
  [/\b(?:dinner|ramen|sushi|pizza)\b/i, 'Dinner', '19:30'],
  [/\bcoffee\b/i, 'Coffee break', '16:00'],
];

const HOUR = /\s*\b(?:to|at|for)\s+(noon|\d{1,2}(?:[:.]\d{2})?(?:\s*[ap]\.?m\b)?)/i;

/** The hour in "move dinner to 8 pm" or "add a museum at 10:30". */
function askedHour(text: string) {
  const time = normalizeTime(HOUR.exec(text)?.[1] ?? '');
  return time ? { time, timeChosen: true } : undefined;
}

/** The stop described by the words after "add" or "with". */
function newStop(phrase: string) {
  const subject =
    phrase
      .replace(/\b(?:to|on|for|into)\s+(?:day\s*\d+|my (?:trip|plan)|the (?:trip|plan))\b.*$/i, '')
      .replace(/\b(?:please|somewhere|something)\b/gi, '')
      .replace(/^\s*(?:an?|the|some)\s+/i, '')
      .replace(/[?.!]+$/, '')
      .trim() || 'coffee';
  const meal = MEALS.find(([pattern]) => pattern.test(subject));
  const sight = /\b(museum|gallery|church|temple)\b/i.test(subject) ? 'culture' : 'leisure';
  const named = `${subject.charAt(0).toUpperCase()}${subject.slice(1)}`;
  return {
    query: meal ? subject.replace(/\bbreak\b/i, '').trim() : subject,
    activity: {
      title: oneLine(named, 80),
      type: meal ? 'food' : /\b(park|garden)\b/i.test(subject) ? 'nature' : sight,
      durationMinutes: meal ? (meal[1] === 'Coffee break' ? 30 : 75) : 90,
      ...(meal ? { time: meal[2] } : {}),
    },
  };
}

/** Looks the wanted thing up; the stop is then named after the place that was found. */
async function stopFor(scene: Scene, phrase: string) {
  const hour = askedHour(phrase);
  const { query, activity } = newStop(hour ? phrase.replace(HOUR, '') : phrase);
  const [place] = await lookup(scene, query);
  return {
    ...activity,
    ...hour,
    ...(place ? { title: oneLine(place.label, 80), placeHandle: place.handle } : {}),
  };
}

async function add(scene: Scene, phrase: string): Promise<string> {
  const day = scene.day;
  if (!day) return 'Open a trip first and I can suggest changes to it.';
  const activity = await stopFor(scene, phrase);
  return propose(scene, `Add ${activity.title} to day ${day.dayNumber}`, {
    op: 'add_activity',
    dayNumber: day.dayNumber,
    activity,
  });
}

async function edit(scene: Scene): Promise<string> {
  if (!scene.has('propose_changes')) return 'Open a trip first and I can suggest changes to it.';
  const text = scene.text;

  const swap = /\b(?:replace|swap)\s+(.+?)\s+(?:with|for)\s+([^?.!]+)/i.exec(text);
  if (swap?.[1] && swap[2]) {
    const old = namedStop(scene, swap[1]);
    if (!old) return `I cannot find "${oneLine(swap[1], 60)}" in your plan.`;
    const activity = await stopFor(scene, swap[2]);
    return propose(scene, `Replace ${old.title} with ${activity.title}`, {
      op: 'replace_activity',
      activityId: old.id,
      activity,
    });
  }

  const added = /\b(?:add|include)\s+(.+)$/i.exec(text)?.[1];
  if (added) {
    // the script does not remember what "these" were
    if (/^(?:one of|it\b|that\b|this\b|them\b)/i.test(added)) {
      return 'Which one? Name the place and I will draft the change.';
    }
    return add(scene, added);
  }

  // "move X to day 3": the day named there is where it goes, not where it is
  const object =
    /\b(?:remove|delete|cancel|skip|drop|move|postpone|shift)\s+(.+?)(?:\s+(?:from|to|on)\s+day\s*\d+|[?.!,]|$)/i.exec(
      text,
    )?.[1];
  const anyStop = !object || /^(?:it|this|that|something|anything|a stop|one stop)$/i.test(object);
  const stop = anyStop ? looseStop(scene.day) : namedStop(scene, object);
  if (!stop) {
    return anyStop ? 'Which stop do you mean?' : `I cannot find "${oneLine(object, 60)}" in your plan.`;
  }
  if (/\b(?:move|postpone|shift)\b/i.test(text)) {
    const hour = askedHour(text);
    const retime = hour && { op: 'update_activity', activityId: stop.id, patch: hour };
    if (retime && !scene.namedDay) return propose(scene, `Move ${stop.title} to ${hour.time}`, retime);
    const here = scene.trip.days.find((d) => d.stops.some((s) => s.id === stop.id));
    const to =
      scene.namedDay && scene.day !== here
        ? scene.day
        : scene.trip.days.find((d) => d.dayNumber === (here?.dayNumber ?? 0) + 1);
    const target = to ?? scene.trip.days.find((d) => d !== here);
    if (!target) return 'There is only one day to plan.';
    const move = { op: 'move_activity', activityId: stop.id, toDayNumber: target.dayNumber };
    const summary = `Move ${stop.title} to day ${target.dayNumber}`;
    return retime
      ? propose(scene, `${summary} at ${hour.time}`, move, retime)
      : propose(scene, summary, move);
  }
  return propose(scene, `Remove ${stop.title}`, { op: 'remove_activity', activityId: stop.id });
}

async function find(scene: Scene): Promise<string> {
  const near = /\bnear\s+(?:my\s+|the\s+)?(?:hotel|stay|accommodation)\b/i.test(scene.text)
    ? 'accommodation'
    : /\bnear me\b/i.test(scene.text)
      ? 'user'
      : undefined;
  const query = scene.text
    .replace(/\bnear\s+(?:my\s+|the\s+)?(?:hotel|stay|accommodation|me)\b/i, '')
    .replace(
      /^\s*(?:can you |please )?(?:find|search for|search|recommend|suggest|where can i (?:get|find|eat)|where(?: is| are)?|show me|any good)\s+/i,
      '',
    )
    .replace(/^\s*(?:me\s+)?(?:an?|some|the)\s+/i, '')
    .replace(/[?.!]+$/, '');
  const found = await lookup(scene, query, near);
  if (found.length === 0) return 'I could not find anything for that.';
  await scene.call('suggest_followups', {
    prompts: [`Add ${found[0]?.label} to day ${scene.day?.dayNumber ?? 1}`, 'What will the weather be like?'],
  });
  return `I found ${found.length === 1 ? 'one option' : `${found.length} options`}; ${found[0]?.label} looks like a good start.`;
}

const INTENTS: [RegExp, (scene: Scene) => Promise<string>][] = [
  [
    /\b(strikes?|news|events?|festivals?|closures?|happening|latest|live|protests?|renovations?)\b/i,
    research,
  ],
  [/\b(weather|rain(?:ing|y)?|forecast|temperature|umbrella)\b(?!.*\b(?:add|replace)\b)/i, weather],
  [/\bhow (?:long|far)\b|\btravel time\b/i, travelTime],
  [
    /\b(lighter|less (?:packed|busy|rushed)|too (?:much|busy|packed)|slow(?:er)? (?:down|day)|free up)\b/i,
    lighten,
  ],
  [/\b(add|include|remove|delete|cancel|skip|drop|move|postpone|shift|replace|swap)\b/i, edit],
  [/\b(open|closed|opening (?:hours|times))\b/i, opening],
  [/\b(get(?:ting)? around|safe(?:ty)?|scams?|etiquette|customs|tipping|public transport|metro)\b/i, guide],
  [
    /\b(find|search|where|recommend|restaurants?|ramen|coffee|museums?|bars?|parks?|dinner|lunch|eat)\b/i,
    find,
  ],
];

const HELP =
  'I am running in demo mode. Ask me to find places, add or move a stop, lighten a day, check opening hours, travel times, the weather or strikes, or tell me what you like.';

const agent: MockAgentHandler = async function* (ctx, api) {
  const text = ctx.lastUserText.trim();
  const trip = readTripView(ctx.system ?? '');
  const named = Number(/\bday\s*(\d+)/i.exec(text)?.[1]);
  const namedDay = trip.days.find((d) => d.dayNumber === named);
  const scene: Scene = {
    text,
    trip,
    day: namedDay ?? trip.days.find((d) => d.dayNumber === trip.selectedDayNumber) ?? trip.days[0],
    namedDay: Boolean(namedDay),
    today: /Now: \S+ (\d{4}-\d{2}-\d{2})/.exec(ctx.system ?? '')?.[1] ?? '2027-03-01',
    has: (name) => ctx.tools.some((t) => t.name === name),
    call: async (name, args) => (await api.call(name, args)) as Outcome,
  };

  const sentences: string[] = [];
  const preference = statedPreference(text);
  if (preference) {
    const result = await scene.call('remember', { items: [preference] });
    sentences.push(
      result.offered === 0 ? 'I already have that on your profile.' : 'Shall I remember that for next time?',
    );
    yield* chunks(sentences[0] ?? '');
  }

  // a statement about taste is not also a search for it
  if (preference) {
    scene.text = text.replace(TASTE, '').replace(DIET, '').replace(REMEMBER, '').replace(/^\W+/, '');
  }
  const intent = INTENTS.find(([pattern]) => pattern.test(scene.text))?.[1];
  if (intent) {
    const answer = await intent(scene);
    yield* chunks(sentences.length > 0 ? ` ${answer}` : answer);
  } else if (!preference) {
    yield* chunks(HELP);
  }
};

export const mockHandlers: MockHandlers = {
  agent: { 'chat.agent': agent },
  text: {
    'chat.web_research': (ctx) => {
      const question = ctx.lastUserText.split('\n\n').at(-1) ?? '';
      return `Demo answer to "${oneLine(question, 120)}": nothing unusual is reported for your dates. This is not a real web search.`;
    },
  },
};
