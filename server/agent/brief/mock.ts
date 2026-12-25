/** Canned destination prose for demo mode. */
import type { InspireRequest } from '../../../shared/api.ts';
import type { MockHandlers } from '../../providers/llm/mock.ts';
import { CITIES, findCityInText, normalizeText } from '../../providers/geocoding/cities.ts';
import { readPayload } from '../payload.ts';

const PHRASES: Record<string, [phrase: string, translation: string][]> = {
  Italy: [
    ['Buongiorno', 'Good morning'],
    ['Grazie', 'Thank you'],
    ['Il conto, per favore', 'The bill, please'],
  ],
  Portugal: [
    ['Bom dia', 'Good morning'],
    ['Obrigado / obrigada', 'Thank you'],
    ['A conta, por favor', 'The bill, please'],
  ],
  Japan: [
    ['Konnichiwa', 'Hello'],
    ['Arigatō gozaimasu', 'Thank you very much'],
    ['O-kaikei onegaishimasu', 'The bill, please'],
  ],
};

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

function compose(payload: { destination?: string; countryName?: string; startDate?: string }) {
  const destination = payload.destination ?? 'this destination';
  const city = findCityInText(destination);
  return {
    summary: `${city?.name ?? destination} rewards slow walking. These notes come from demo mode.`,
    tipping: 'Tips are appreciated for good service but rarely expected.',
    transportTips: ['Walk the central districts.', 'Buy a day pass if you ride more than three times.'],
    safetyTips: ['Keep valuables close in crowded places.'],
    etiquette: ['Greet before asking a question.', 'Dress modestly at places of worship.'],
    phrases: (PHRASES[payload.countryName ?? ''] ?? []).map(([phrase, translation]) => ({
      phrase,
      translation,
    })),
    packing: ['Comfortable walking shoes', 'A refillable water bottle', 'A light layer for the evening'],
    bestAreas: [{ name: 'Historic centre', why: 'Most sights are within walking distance.' }],
    entryNote: 'Check official government sources for current entry requirements.',
  };
}

function ideas(req: Partial<InspireRequest>) {
  const excluded = new Set((req.exclude ?? []).map(normalizeText));
  const wanted = new Set(req.interests ?? []);
  const fit = (key: string) => PITCHES[key]?.[1].filter((i) => wanted.has(i)).length ?? 0;
  return {
    ideas: CITIES.filter((c) => PITCHES[c.key] && !excluded.has(normalizeText(c.name)))
      .sort((a, b) => fit(b.key) - fit(a.key))
      .slice(0, 4)
      .map((c) => {
        const [tagline, bestFor, estimatedDailyBudget] = PITCHES[c.key] ?? ['', [], 100];
        return {
          destination: c.name,
          country: c.country,
          tagline,
          why: req.vibe
            ? `A good match for "${req.vibe.slice(0, 80)}".`
            : `${c.name} is easy to enjoy on a first visit.`,
          bestFor,
          estimatedDailyBudget,
          currency: 'EUR',
          weatherNote: 'Demo data: check the forecast closer to the date.',
        };
      }),
  };
}

export const mockHandlers: MockHandlers = {
  object: {
    'brief.compose': (ctx) => compose(readPayload<{ destination: string; countryName: string }>(ctx)),
    'brief.inspire': (ctx) => ideas(readPayload<InspireRequest>(ctx)),
  },
  text: {
    'brief.live': () =>
      'Demo live update: no closures or strikes are reported for your dates. This is not a real web search.',
  },
};
