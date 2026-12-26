/** Canned destination prose for demo mode: deterministic and city-aware for the demo cities. */
import type { MockHandlers } from '../../providers/llm/mock.ts';
import { CITIES, findCityInText, normalizeText } from '../../providers/geocoding/cities.ts';
import { readPayload } from '../payload.ts';
import type { ComposeInput, Draft } from './compose.ts';

interface Guide {
  summary: string;
  tipping: string;
  transportTips: string[];
  safetyTips: string[];
  etiquette: string[];
  phrases: [phrase: string, translation: string, pronunciation: string][];
  phrasesLanguage?: string;
  bestAreas: [name: string, why: string][];
}

const GUIDES: Record<string, Guide> = {
  rome: {
    summary:
      'Rome layers ancient ruins, baroque squares and long lunches into a very walkable center. These notes come from demo mode.',
    tipping: 'Service is usually included; rounding up for good service is appreciated.',
    transportTips: ['Walk the historic center.', 'Validate bus and tram tickets when you board.'],
    safetyTips: ['Watch your bag on crowded buses and around the main sights.'],
    etiquette: ['Cover shoulders and knees in churches.', 'Greet shopkeepers when you walk in.'],
    phrases: [
      ['Buongiorno', 'Good morning', 'bwon-JOR-no'],
      ['Grazie', 'Thank you', 'GRAHT-syeh'],
      ['Il conto, per favore', 'The bill, please', 'eel KON-toh pehr fah-VOH-reh'],
    ],
    phrasesLanguage: 'it',
    bestAreas: [
      ['Monti', 'Lively lanes within reach of the ancient sites.'],
      ['Trastevere', 'Cobbled streets and plenty of places to eat.'],
    ],
  },
  lisbon: {
    summary:
      'Lisbon is a city of hills, tiled facades and river light, easy to enjoy at a slow pace. These notes come from demo mode.',
    tipping: 'Rounding up or leaving small change is plenty.',
    transportTips: [
      'Use trams and funiculars for the steepest climbs.',
      'A reloadable card covers the metro.',
    ],
    safetyTips: ['Keep an eye on your bag on tram 28.'],
    etiquette: ['Stay quiet during fado songs.', 'Greet people before asking for help.'],
    phrases: [
      ['Bom dia', 'Good morning', 'bong DEE-ah'],
      ['Obrigado / obrigada', 'Thank you', 'oh-bree-GAH-doo / oh-bree-GAH-dah'],
      ['A conta, por favor', 'The bill, please', 'ah KON-tah poor fah-VOR'],
    ],
    phrasesLanguage: 'pt',
    bestAreas: [
      ['Baixa and Chiado', 'Central, flat in places and well connected.'],
      ['Alfama', 'Old lanes and fado houses on the hillside.'],
    ],
  },
  tokyo: {
    summary:
      'Tokyo is a patchwork of districts, each with its own food, shops and pace. These notes come from demo mode.',
    tipping: 'Tipping is not customary and can cause confusion.',
    transportTips: ['Get a rechargeable IC card for trains.', 'Check the last train before a late night.'],
    safetyTips: ['Follow your hotel guidance on earthquakes.'],
    etiquette: ['Queue for trains and keep your voice low on board.', 'Take off your shoes where asked.'],
    phrases: [
      ['Konnichiwa', 'Hello', 'kohn-NEE-chee-wah'],
      ['Arigatō gozaimasu', 'Thank you very much', 'ah-ree-GAH-toh go-zai-mahs'],
      ['O-kaikei onegaishimasu', 'The bill, please', 'oh-KAI-kay oh-neh-GAI-shee-mahs'],
    ],
    phrasesLanguage: 'ja-Latn',
    bestAreas: [
      ['Shinjuku', 'Very well connected, busy late into the night.'],
      ['Asakusa', 'A calmer base with an older feel.'],
    ],
  },
};

function genericGuide(name: string): Guide {
  return {
    summary: `${name} rewards slow walking and a little curiosity. These notes come from demo mode.`,
    tipping: 'Tips are appreciated for good service but rarely expected.',
    transportTips: ['Walk the central districts.', 'Look for a day pass if you ride often.'],
    safetyTips: ['Keep valuables close in crowded places.'],
    etiquette: ['Greet before asking a question.', 'Dress modestly at places of worship.'],
    phrases: [],
    bestAreas: [['Historic center', 'Most sights are within walking distance.']],
  };
}

function packingFor({
  weather = '',
  traveler = '',
  activities = [],
  facts,
}: Partial<ComposeInput>): string[] {
  const hints = activities.join(' ');
  const plugs = facts?.plugTypes;
  return [
    'Comfortable walking shoes',
    'A refillable water bottle',
    /rain/i.test(weather) ? 'A compact umbrella' : '',
    /freezing|cold|cool/i.test(weather) ? 'Warm layers' : '',
    /mild/i.test(weather) ? 'A light layer for the evening' : '',
    /warm|hot/i.test(weather) ? 'Breathable clothes' : '',
    /strong sun|warm|hot/i.test(weather) ? 'Sunscreen and a hat' : '',
    plugs ? `A plug adapter if yours do not fit type ${plugs.join('/')} sockets` : '',
    /mobility needs/i.test(traveler) ? 'Mobility aids and any spare parts for them' : '',
    /children/i.test(traveler) ? 'Snacks and a small first-aid kit for the children' : '',
    /dietary needs/i.test(traveler) ? 'A card explaining your diet in the local language' : '',
    /hik|trail/i.test(hints) ? 'Hiking shoes' : '',
    /beach|swim|surf/i.test(hints) ? 'Swimwear' : '',
    /church|basilica|cathedral|temple|shrine|mosque/i.test(hints)
      ? 'Clothes that cover shoulders and knees'
      : '',
  ].filter(Boolean);
}

function compose(input: Partial<ComposeInput>): Draft {
  const destination = input.destination ?? 'This destination';
  const city = findCityInText(destination);
  const guide = GUIDES[city?.key ?? ''] ?? genericGuide(city?.name ?? destination);
  return {
    summary: guide.summary,
    tipping: guide.tipping,
    transportTips: guide.transportTips,
    safetyTips: guide.safetyTips,
    etiquette: guide.etiquette,
    phrases: guide.phrases.map(([phrase, translation, pronunciation]) => ({
      phrase,
      translation,
      pronunciation,
    })),
    phrasesLanguage: guide.phrasesLanguage,
    packing: packingFor(input),
    bestAreas: guide.bestAreas.map(([name, why]) => ({ name, why })),
    entryNote:
      'Entry rules depend on your nationality and change from time to time. Check official government sources before you book.',
    // only read when search results stood in for live grounding
    events: input.tripDates
      ? [{ name: 'Demo street festival', date: input.tripDates.start, source: 1 }]
      : undefined,
  };
}

const PITCHES: Record<string, [tagline: string, bestFor: string[], dailyBudget: number]> = {
  rome: ['Ancient streets and long lunches', ['history', 'food', 'art'], 130],
  lisbon: ['Sunlit hills above the river', ['food', 'photography', 'music'], 95],
  tokyo: ['Shrines, neon and unbeatable food', ['food', 'shopping', 'local_life'], 140],
  porto: ['Port cellars and tiled lanes', ['food', 'architecture'], 85],
  kyoto: ['Temples, gardens and tea', ['history', 'nature'], 120],
  barcelona: ['Gaudí and the sea', ['architecture', 'nightlife'], 125],
  marrakech: ['Souks and courtyard gardens', ['shopping', 'local_life'], 75],
  prague: ['A fairy-tale old town', ['history', 'architecture'], 85],
};

interface IdeaRequest {
  vibe: string;
  interests: string[];
  exclude: string[];
}

function ideas({ vibe, interests = [], exclude = [] }: Partial<IdeaRequest>) {
  const excluded = new Set(exclude.map((name) => normalizeText(name.split(',')[0]?.trim() ?? '')));
  const wanted = new Set(interests);
  const fit = (key: string) => PITCHES[key]?.[1].filter((i) => wanted.has(i)).length ?? 0;
  return {
    ideas: CITIES.filter((c) => PITCHES[c.key] && !excluded.has(normalizeText(c.name)))
      .sort((a, b) => fit(b.key) - fit(a.key))
      .slice(0, 6)
      .map((c) => {
        const [tagline, bestFor, estimatedDailyBudget] = PITCHES[c.key] ?? ['', [], 100];
        const shared = bestFor.filter((i) => wanted.has(i)).map((i) => i.replaceAll('_', ' '));
        const general = vibe
          ? `A good match for "${vibe.slice(0, 80)}".`
          : `${c.name} is easy to enjoy on a first visit.`;
        return {
          destination: c.name,
          country: c.country,
          tagline,
          why: shared.length > 0 ? `Strong on ${shared.join(' and ')}, which you asked for.` : general,
          bestFor,
          estimatedDailyBudget,
          currency: 'EUR',
        };
      }),
  };
}

export const mockHandlers: MockHandlers = {
  object: {
    'brief.compose': (ctx) => compose(readPayload<ComposeInput>(ctx)),
    'brief.inspire': (ctx) => ideas(readPayload<IdeaRequest>(ctx)),
  },
  text: {
    'brief.live': (ctx) => {
      const city = findCityInText(ctx.lastUserText)?.name ?? 'your destination';
      return `Demo live update for ${city}: no closures or strikes are reported for your dates. This is not a real web search.`;
    },
  },
};
