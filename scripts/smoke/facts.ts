/**
 * Live checks of the open-data, events and web search providers.
 *
 *   node --env-file-if-exists=.env scripts/smoke/facts.ts
 *
 * Wikimedia, Nager.Date and Frankfurter need no key (set CICERONE_CONTACT, as Wikimedia asks);
 * Ticketmaster, Tavily and Brave run when their keys are set. A service this machine cannot reach is
 * reported and skipped. Behind an HTTPS proxy, add NODE_USE_ENV_PROXY=1.
 */
import { addDays } from '../../shared/engine/time.ts';
import { loadEnv } from '../../server/env.ts';
import { createMemoryCache } from '../../server/lib/cache.ts';
import { buildUserAgent, createHttp } from '../../server/lib/http.ts';
import type { ProviderContext } from '../../server/providers/context.ts';
import { createTicketmasterEvents } from '../../server/providers/events/ticketmaster.ts';
import { createOpenFacts } from '../../server/providers/facts/open.ts';
import { createWikimediaKnowledge } from '../../server/providers/knowledge/wikimedia.ts';
import { createBraveSearch } from '../../server/providers/search/brave.ts';
import { createTavilySearch } from '../../server/providers/search/tavily.ts';
import type { Logger, WebSearchProvider } from '../../server/types.ts';

const env = loadEnv();
const problems: string[] = [];
const collect = (message: string, data?: Record<string, unknown>) => {
  const error = data?.error;
  problems.push(`${message}${error instanceof Error ? `: ${error.message}` : ''}`);
};
const logger: Logger = { debug: () => {}, info: () => {}, warn: collect, error: collect };

/** Tells "cannot reach the service" apart from "the service answered something unexpected". */
const traffic = { attempted: 0, answered: 0 };
const watchedFetch: typeof fetch = async (input, init) => {
  traffic.attempted++;
  const res = await fetch(input, init);
  traffic.answered++;
  return res;
};

const context = (): ProviderContext => ({
  env,
  cache: createMemoryCache(),
  logger,
  http: createHttp({ userAgent: buildUserAgent(env), logger, fetchImpl: watchedFetch }),
  now: () => new Date(),
});

function expect(condition: unknown, what: string): asserts condition {
  if (!condition) throw new Error(`expected ${what}`);
}

let failed = 0;
async function check(name: string, run: () => Promise<string>): Promise<void> {
  problems.length = 0;
  traffic.attempted = traffic.answered = 0;
  let detail: string;
  let passed = true;
  try {
    detail = await run();
  } catch (err) {
    passed = false;
    detail = err instanceof Error ? err.message : String(err);
  }
  // a provider answers "nothing" when offline, which must count neither as a pass nor a failure
  if (traffic.attempted > 0 && traffic.answered === 0) {
    console.log(`skip  ${name}: the service cannot be reached from here`);
  } else if (passed) {
    console.log(`ok    ${name}: ${detail}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}: ${[detail, ...problems].join('; ')}`);
  }
}

const today = new Date().toISOString().slice(0, 10);
const year = Number(today.slice(0, 4));
const rome = { lat: 41.9028, lng: 12.4964 };
const ctx = context();
const knowledge = createWikimediaKnowledge(ctx);
const facts = createOpenFacts(ctx);

await check('bundled country facts', async () => {
  const italy = await facts.findCountry('Italia');
  expect(italy?.code === 'IT', 'Italia to be Italy');
  return `${italy.name}, ${italy.currencyCode}, plugs ${italy.plugTypes?.join('/')}`;
});

await check('Wikipedia summary', async () => {
  const summary = await knowledge.summary('Rome');
  expect(summary, 'an article about Rome');
  expect(summary.url.startsWith('https://en.wikipedia.org/'), 'a Wikipedia link');
  expect(summary.imageUrl && summary.location, 'an image and coordinates');
  return summary.url;
});

await check('Wikipedia disambiguation page', async () => {
  expect((await knowledge.summary('Mercury')) === null, 'no summary for an ambiguous title');
  return 'skipped as intended';
});

await check('Wikipedia search', async () => {
  const found = await knowledge.search({ query: 'Pantheon', near: rome, limit: 3 });
  expect(found.length > 0, 'results for "Pantheon" near Rome');
  return found.map((f) => f.title).join(', ');
});

await check('Wikipedia geosearch', async () => {
  const found = await knowledge.search({ query: 'things to do', near: rome, limit: 5 });
  expect(
    found.some((f) => f.location),
    'places around Rome',
  );
  return found.map((f) => f.title).join(', ');
});

for (const [destination, lang] of [
  ['Rome, Italy', 'en'],
  ['New York, USA', 'en'],
  ['Berlin, Deutschland', 'de'],
  ['Lisbon, Portugal', 'fr'],
] as const) {
  await check(`Wikivoyage guide, ${destination} (${lang})`, async () => {
    const guide = await knowledge.travelGuide(destination, lang);
    expect(guide, 'a guide');
    const keys = Object.keys(guide.sections);
    expect(keys.includes('see') && keys.length >= 5, `the usual sections, got ${keys.join(', ') || 'none'}`);
    return `${guide.url} (${keys.join(', ')})`;
  });
}

await check('Nager.Date public holidays', async () => {
  const holidays = await facts.holidays({
    countryCode: 'IT',
    start: `${year}-12-20`,
    end: `${year + 1}-01-02`,
  });
  expect(holidays?.some((h) => h.date === `${year}-12-25`) === true, 'Christmas in Italy');
  return (holidays ?? []).map((h) => `${h.date} ${h.name}`).join(', ');
});

await check('Frankfurter exchange rate', async () => {
  const rate = await facts.fx({ base: 'EUR', quote: 'JPY' });
  expect(rate, 'a rate for EUR/JPY');
  return `1 EUR = ${rate.rate} JPY on ${rate.date}`;
});

await check('Frankfurter unknown currency', async () => {
  expect((await facts.fx({ base: 'EUR', quote: 'XXX' })) === null, 'no rate for XXX');
  return 'no rate, as intended';
});

if (env.ticketmasterApiKey) {
  await check('Ticketmaster events', async () => {
    const events = createTicketmasterEvents(context());
    const found = await events.search({
      location: { lat: 51.5074, lng: -0.1278 },
      start: addDays(today, 14),
      end: addDays(today, 20),
      limit: 5,
    });
    expect(found.length > 0, 'events in London');
    return found.map((e) => `${e.date} ${e.name}`).join(', ');
  });
} else {
  console.log('skip  Ticketmaster events: TICKETMASTER_API_KEY is not set');
}

async function checkSearch(search: WebSearchProvider): Promise<void> {
  await check(`${search.id} web search`, async () => {
    const results = await search.search({
      query: 'Colosseum Rome opening hours',
      maxResults: 3,
      freshnessDays: 365,
      languageCode: 'en',
      countryCode: 'IT',
    });
    expect(results.length > 0, 'results');
    return results.map((r) => `${r.siteName} (${r.publishedAt ?? 'undated'})`).join(', ');
  });
}

if (env.tavilyApiKey) await checkSearch(createTavilySearch(context()));
else console.log('skip  tavily web search: TAVILY_API_KEY is not set');
if (env.braveSearchApiKey) await checkSearch(createBraveSearch(context()));
else console.log('skip  brave web search: BRAVE_SEARCH_API_KEY is not set');

process.exitCode = failed > 0 ? 1 : 0;
