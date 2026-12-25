/** Demo encyclopedia and travel guide text. */
import type { KnowledgeProvider, WikiSummary } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { CITIES, findCityInText, normalizeText } from '../geocoding/cities.ts';
import { DEMO_PLACES } from '../places/gazetteer.ts';
import { haversineMeters } from '../routing/estimate.ts';

const CITY_GUIDES: Record<string, { extract: string; sections: Record<string, string> }> = {
  rome: {
    extract: 'Rome is the capital of Italy, with almost three thousand years of art and architecture.',
    sections: {
      Understand: 'Rome layers ancient, Renaissance and Baroque monuments within a walkable centre.',
      'Get around': 'Walk the historic centre; use metro lines A and B for longer hops.',
      'Stay safe': 'Watch for pickpockets on crowded buses and around the main sights.',
      Eat: 'Try carbonara, cacio e pepe, supplì and artisan gelato.',
      Respect: 'Cover shoulders and knees in churches.',
    },
  },
  lisbon: {
    extract: 'Lisbon is the capital of Portugal, built on seven hills above the Tagus estuary.',
    sections: {
      Understand: 'Lisbon is known for its tiled facades, viewpoints and fado music.',
      'Get around': 'Combine the metro with trams and funiculars on the steep hills.',
      'Stay safe': 'Keep an eye on your bag on tram 28.',
      Eat: 'Try grilled sardines, bacalhau and pastéis de nata.',
      Respect: 'Fado houses expect silence during songs.',
    },
  },
  tokyo: {
    extract: 'Tokyo is the capital of Japan and one of the largest metropolitan areas in the world.',
    sections: {
      Understand: 'Tokyo is a patchwork of districts, each with its own character.',
      'Get around': 'Use a rechargeable IC card on trains and the metro.',
      'Stay safe': 'Tokyo is very safe; follow earthquake guidance in your hotel.',
      Eat: 'Try ramen, sushi, tempura and food halls in department store basements.',
      Respect: 'Queue for trains and avoid phone calls on board.',
    },
  },
};

const wikiUrl = (host: string, title: string) =>
  `https://${host}/wiki/${encodeURIComponent(title.replaceAll(' ', '_'))}`;

function summaryFor(title: string, lang: string): WikiSummary {
  const wanted = normalizeText(title);
  const place = DEMO_PLACES.find((p) => normalizeText(p.name) === wanted);
  const city = place ? undefined : CITIES.find((c) => normalizeText(c.name) === wanted);
  const name = place?.name ?? city?.name ?? title;
  return {
    title: name,
    extract:
      place?.blurb ??
      (city ? CITY_GUIDES[city.key]?.extract : undefined) ??
      `${name} is worth a look. This is placeholder text from demo mode.`,
    url: wikiUrl(`${lang}.wikipedia.org`, name),
    lang,
    location: place?.location ?? city?.location,
    thumbnailUrl: '/demo/city.svg',
  };
}

export function createMockKnowledge(_ctx?: ProviderContext): KnowledgeProvider {
  return {
    summary: (title, lang = 'en') => Promise.resolve(title.trim() ? summaryFor(title.trim(), lang) : null),
    search({ query, lang = 'en', near, limit = 5 }) {
      const wanted = normalizeText(query.trim());
      const found = DEMO_PLACES.filter(
        (p) =>
          wanted !== '' &&
          normalizeText(p.name).includes(wanted) &&
          (!near || haversineMeters(near, p.location) < 50_000),
      ).map((p) => summaryFor(p.name, lang));
      const results = found.length > 0 || !query.trim() ? found : [summaryFor(query.trim(), lang)];
      return Promise.resolve(results.slice(0, limit));
    },
    travelGuide(destination, lang = 'en') {
      const city = findCityInText(destination);
      const name = city?.name ?? destination.trim();
      if (!name) return Promise.resolve(null);
      return Promise.resolve({
        title: name,
        url: wikiUrl(`${lang}.wikivoyage.org`, name),
        sections: (city ? CITY_GUIDES[city.key]?.sections : undefined) ?? {
          Understand: `${name} has plenty to explore. This is placeholder text from demo mode.`,
          'Get around': 'Check local public transport passes; walk where you can.',
          'Stay safe': 'Take the usual precautions with valuables.',
        },
      });
    },
  };
}
