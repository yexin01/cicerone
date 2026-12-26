/**
 * Live check of the places and geocoding providers. Run by hand:
 *
 *   node --env-file-if-exists=.env scripts/smoke/places.ts
 *
 * The open-data checks need no key. The Google checks need GOOGLE_MAPS_API_KEY and run in the
 * content mode GOOGLE_MAPS_EEA selects; they make a few billed requests, counted per SKU at the end.
 * Exits non-zero only when a service that could be reached misbehaves.
 */
import { randomUUID } from 'node:crypto';
import { loadEnv } from '../../server/env.ts';
import { createMemoryCache } from '../../server/lib/cache.ts';
import { AppError } from '../../server/lib/errors.ts';
import { buildUserAgent, createHttp } from '../../server/lib/http.ts';
import { createLogger } from '../../server/lib/logger.ts';
import type { ProviderContext } from '../../server/providers/context.ts';
import { createOpenGeocoding } from '../../server/providers/geocoding/open.ts';
import { createGooglePlaces } from '../../server/providers/places/google.ts';
import { openData, type OsmFeature } from '../../server/providers/places/openServices.ts';
import { createOsmPlaces } from '../../server/providers/places/osm.ts';
import { lookupOsmHours } from '../../server/providers/places/osmHours.ts';

const rome = { lat: 41.8902, lng: 12.4922 };
const usage = new Map<string, number>();
let failures = 0;

function say(line: string) {
  process.stdout.write(`${line}\n`);
}

/** The billing SKU of a Google request, or the host of any other. */
function sku(url: URL, mask: string): string {
  if (url.host !== 'places.googleapis.com') return url.host;
  if (url.pathname.endsWith(':autocomplete')) return 'Google Autocomplete (New)';
  if (url.pathname.endsWith('/media')) return 'Google Place Details Photos';
  if (url.pathname.endsWith(':searchText')) {
    return mask === 'places.id'
      ? 'Google Text Search Essentials (IDs Only)'
      : 'Google Text Search Enterprise';
  }
  if (mask === 'id,location') return 'Google Place Details Essentials';
  if (/editorialSummary|reviewSummary/.test(mask)) return 'Google Place Details Enterprise + Atmosphere';
  if (/rating|OpeningHours/.test(mask)) return 'Google Place Details Enterprise';
  return 'Google Place Details Pro';
}

const countingFetch: typeof fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const name = sku(url, new Headers(init?.headers).get('x-goog-fieldmask') ?? '');
  usage.set(name, (usage.get(name) ?? 0) + 1);
  return fetch(input, init);
};

const unreachable = (err: unknown) =>
  err instanceof AppError && /could not be reached|took too long/.test(err.message);

const skip = (label: string, why: string) => say(`  skipped  ${label}: ${why}`);

/** True when the check ran and passed. */
async function check(label: string, run: () => Promise<string>): Promise<boolean> {
  try {
    say(`  ok       ${label}: ${await run()}`);
    return true;
  } catch (err) {
    if (unreachable(err)) {
      skip(label, 'the host cannot be reached from here');
    } else {
      failures++;
      say(`  FAILED   ${label}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return false;
  }
}

function expectThat(condition: unknown, what: string): asserts condition {
  if (!condition) throw new Error(`expected ${what}`);
}

async function openChecks(ctx: ProviderContext) {
  const places = createOsmPlaces(ctx);
  const geocoding = createOpenGeocoding(ctx);
  say('Open data (Nominatim, Photon, Open-Meteo, Wikimedia)');
  await check('geocode', async () => {
    const [city] = await geocoding.geocode({ query: 'Rome, Italy', limit: 1 });
    expectThat(city?.countryCode === 'IT', 'Rome in Italy');
    return city.displayName;
  });
  let id: string | undefined;
  await check('search', async () => {
    const [found] = await places.searchText({ query: 'Pantheon, Rome', near: rome, limit: 1 });
    expectThat(found, 'a match for the Pantheon');
    id = found.id;
    return `${found.name} (${found.id})`;
  });
  if (!id) skip('details', 'there is no search result to look up');
  else {
    const found = id;
    await check('details', async () => {
      const place = await places.getDetails(found, { level: 'full' });
      expectThat(place, 'details of the place just found');
      return `${place.name}; hours ${place.openingHours ? 'yes' : 'no'}; photo ${place.photo ? 'yes' : 'no'}`;
    });
  }
  // the app asks one service when the other one fails, which would hide it here
  const data = openData(ctx);
  const point = { lat: String(rome.lat), lon: String(rome.lng) };
  const museums = { include: 'osm.tourism.museum', limit: '20' };
  const some = (found: OsmFeature[]) => {
    const named = found.flatMap((museum) => museum.name ?? []);
    expectThat(named.length >= 3, 'museums in Rome');
    return `${named.length}, ${named.slice(0, 4).join(', ')}`;
  };
  const nominatimWorks = await check('closest of a kind (Nominatim)', async () =>
    some(await data.nominatimSearch({ q: `[tourism=museum] ${rome.lat},${rome.lng}`, limit: '40' }, 'en')),
  );
  await check('closest of a kind (Photon)', async () =>
    some(await data.photonReverse(new URLSearchParams({ ...point, radius: '3', ...museums }))),
  );
  await check('best known of a town (Photon)', async () =>
    some(await data.photonSearch(new URLSearchParams({ bbox: '12.40,41.85,12.56,41.95', ...museums }))),
  );
  await check('autocomplete', async () => {
    const found = await places.autocomplete({ input: 'Flore', kind: 'destination' });
    expectThat(found.length > 0, 'suggestions for "Flore"');
    return found
      .map((s) => s.primaryText)
      .slice(0, 3)
      .join(', ');
  });
  // this lookup never throws, so it can only be judged when Nominatim answers
  if (!nominatimWorks) skip('opening hours by name', 'Nominatim did not answer above');
  else {
    await check('opening hours by name', async () => {
      const found = await lookupOsmHours(ctx, {
        name: 'Pantheon',
        location: { lat: 41.8986, lng: 12.4769 },
      });
      return found ? `${found.osmId}: ${found.openingHours.weekdayDescriptions?.[0] ?? ''}` : 'none found';
    });
  }
}

async function googleChecks(ctx: ProviderContext) {
  const { env } = ctx;
  const content = env.googleMapsEea ? 'reference' : 'full';
  const autocomplete =
    env.googlePlacesAutocomplete === 'on' || (env.googlePlacesAutocomplete === 'auto' && !env.googleMapsEea);
  const places = createGooglePlaces(ctx, { content, autocomplete });
  say(`Google Places, ${content} mode, autocomplete ${autocomplete ? 'on' : 'off'}`);

  let id: string | undefined;
  await check('search', async () => {
    const found = await places.searchText({ query: 'Colosseum, Rome', near: rome, limit: 2 });
    const [first] = found;
    expectThat(first?.location, 'a located result');
    if (content === 'reference') {
      const extra = Object.keys(first).filter((k) => !['provider', 'id', 'name', 'location'].includes(k));
      expectThat(extra.length === 0 && first.name === 'Colosseum, Rome', 'only ids and coordinates');
    }
    id = first.id;
    return `${found.length} result(s), first ${first.id}`;
  });
  if (!id) skip('details', 'there is no search result to look up');
  else {
    const found = id;
    await check('details', async () => {
      const place = await places.getDetails(found, { level: 'planning', nameHint: 'Colosseum' });
      expectThat(place?.location, 'details of the place just found');
      return `time zone ${place.timeZone ?? '?'}; hours ${place.openingHours ? 'yes' : 'no'}`;
    });
    if (content === 'full') {
      await check('full details and photo', async () => {
        const place = await places.getDetails(found, { level: 'full' });
        expectThat(place, 'full details');
        const ref = new URL(place.photos?.[0]?.url ?? '', 'https://x.invalid').searchParams.get('ref');
        const url = ref ? await places.resolvePhoto(ref, 400) : null;
        return `${place.photos?.length ?? 0} photo(s), resolved ${url ? 'yes' : 'no'}`;
      });
    }
  }
  if (autocomplete) {
    await check('autocomplete session', async () => {
      const sessionToken = randomUUID();
      const [first] = await places.autocomplete({
        input: 'Trevi Fou',
        kind: 'place',
        near: rome,
        sessionToken,
      });
      expectThat(first, 'a suggestion for "Trevi Fou"');
      const place = await places.getDetails(first.placeId, { sessionToken });
      expectThat(place, 'details closing the session');
      return `${first.primaryText} -> ${place.id}`;
    });
  }
}

async function main() {
  const env = loadEnv(process.env);
  if (env.mock) {
    say('CICERONE_MOCK is set: demo mode calls no provider, so there is nothing to check.');
    return;
  }
  const logger = createLogger({ level: 'error' });
  const ctx: ProviderContext = {
    env,
    cache: createMemoryCache(),
    logger,
    http: createHttp({ userAgent: buildUserAgent(env), logger, fetchImpl: countingFetch }),
    now: () => new Date(),
  };
  await openChecks(ctx);
  if (env.googleMapsServerKey) await googleChecks(ctx);
  else say('Google Places: GOOGLE_MAPS_API_KEY is not set, skipped.');

  say('Requests sent:');
  for (const [name, count] of [...usage].sort()) say(`  ${String(count).padStart(3)}  ${name}`);
  if (failures > 0) process.exitCode = 1;
}

await main();
