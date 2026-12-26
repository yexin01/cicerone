import { describe, expect, it } from 'vitest';
import searchPantheon from './__fixtures__/search-pantheon.json' with { type: 'json' };
import summaryRome from './__fixtures__/summary-rome.json' with { type: 'json' };
import pageRome from './__fixtures__/voyage-page-rome.json' with { type: 'json' };
import titlesRome from './__fixtures__/voyage-titles-rome.json' with { type: 'json' };
import { hang, json, testContext, type Call, type Reply } from './testContext.ts';
import { createWikimediaKnowledge } from './wikimedia.ts';
import { cpuTimer } from '../../testing.ts';

const WEEK = 7 * 86_400;
const ROME = { lat: 41.9028, lng: 12.4964 };

function provider(reply: (call: Call) => Reply | Promise<Reply>) {
  const test = testContext(reply);
  return { ...test, knowledge: createWikimediaKnowledge(test.ctx, { minIntervalMs: 0 }) };
}

const query = (call: Call | undefined) => Object.fromEntries(call?.url.searchParams ?? []);

describe('summary', () => {
  it('asks the REST summary endpoint with an identifying User-Agent and maps the answer', async () => {
    const { knowledge, calls } = provider(() => summaryRome);

    await expect(knowledge.summary('Rome')).resolves.toEqual({
      title: 'Rome',
      extract:
        'Rome is the capital city of Italy. It is also the capital of the Lazio region. It is situated on the Tiber.',
      url: 'https://en.wikipedia.org/wiki/Rome',
      lang: 'en',
      thumbnailUrl: summaryRome.thumbnail.source,
      // not the original, which can be tens of megabytes
      imageUrl: summaryRome.thumbnail.source.replace('/330px-', '/960px-'),
      location: { lat: 41.89305556, lng: 12.48277778 },
    });
    expect(calls.map((c) => c.url.href)).toEqual(['https://en.wikipedia.org/api/rest_v1/page/summary/Rome']);
    expect(calls[0]?.headers.get('user-agent')).toMatch(/^Cicerone\/\S+ \(\+ops@example\.com\)$/);
  });

  it('encodes the title into one path segment and never builds "." or ".." paths', async () => {
    const { knowledge, calls } = provider(() => summaryRome);

    await knowledge.summary('  AC/DC  live?  ');
    for (const title of ['..', '.', '', '   ', 'A|B', 'x'.repeat(300)]) {
      await expect(knowledge.summary(title)).resolves.toBeNull();
    }

    expect(calls.map((c) => c.url.pathname)).toEqual(['/api/rest_v1/page/summary/AC%2FDC_live%3F']);
    expect(calls[0]?.url.search).toBe('');
  });

  it.each([
    ['a disambiguation page', () => ({ ...summaryRome, type: 'disambiguation' })],
    ['the main page', () => ({ ...summaryRome, type: 'mainpage' })],
    ['an unknown title', () => json({ title: 'Not found.' }, 404)],
    ['an empty 404', () => new Response(null, { status: 404 })],
    ['a page without text', () => ({ type: 'standard', title: 'Stub', extract: '' })],
  ])('returns null for %s', async (_, reply) => {
    const { knowledge } = provider(reply);
    await expect(knowledge.summary('Mercury')).resolves.toBeNull();
  });

  it('keeps the languages apart, and only ever builds Wikimedia host names', async () => {
    const { knowledge, calls } = provider(() => summaryRome);

    await expect(knowledge.summary('Roma', 'it-IT')).resolves.toMatchObject({ lang: 'it' });
    await expect(knowledge.summary('Roma', 'en')).resolves.toMatchObject({ lang: 'en' });
    await knowledge.summary('Oslo', 'nb');
    await knowledge.summary('Rome', 'evil.example.com/x?');

    expect(calls.map((c) => c.url.host)).toEqual([
      'it.wikipedia.org',
      'en.wikipedia.org',
      'no.wikipedia.org',
      'en.wikipedia.org',
    ]);
  });

  it('drops links and images that are not what they claim to be', async () => {
    const { knowledge } = provider(() => ({
      ...summaryRome,
      thumbnail: { source: 'https://upload.wikimedia.org/wikipedia/en/a/a1/Non_free.jpg' },
      originalimage: { source: 'data:image/png;base64,AAAA' },
      content_urls: { desktop: { page: 'javascript:alert(1)' } },
      coordinates: { lat: 999, lon: 0 },
    }));

    const summary = await knowledge.summary('Rome');

    expect(summary).toMatchObject({ url: 'https://en.wikipedia.org/wiki/Rome' });
    expect(summary).toMatchObject({ thumbnailUrl: undefined, imageUrl: undefined, location: undefined });
  });

  it.each([
    // smaller than a cover: there is no larger copy, only the original
    ['/9/91/Porto.jpg', 640, '330px-Porto.jpg', 'upload.wikimedia.org/wikipedia/commons/9/91/Porto.jpg'],
    ['/a/a1/Map.svg', 1500, '330px-Map.svg.png', 'commons/thumb/a/a1/Map.svg/960px-Map.svg.png'],
    // its pages have a name of their own, and no browser shows the original
    ['/b/b2/Old.tif', 4000, 'lossy-page1-330px-Old.tif.jpg', 'Old.tif/lossy-page1-330px-Old.tif.jpg'],
  ])('gives %s, %i wide, as a cover', async (file, width, small, cover) => {
    const { knowledge } = provider(() => ({
      ...summaryRome,
      thumbnail: { source: `https://upload.wikimedia.org/wikipedia/commons/thumb${file}/${small}` },
      originalimage: { source: `https://upload.wikimedia.org/wikipedia/commons${file}`, width },
    }));
    const summary = await knowledge.summary('Rome');
    expect(summary?.thumbnailUrl?.endsWith(small)).toBe(true);
    expect(summary?.imageUrl?.endsWith(cover)).toBe(true);
  });

  it('caches for a week and a failure for ten minutes, returning null rather than throwing', async () => {
    let fail = true;
    const { knowledge, calls, advance, warnings } = provider(() =>
      fail ? json({}, 500) : json(summaryRome),
    );

    await expect(knowledge.summary('Rome')).resolves.toBeNull();
    expect(warnings).toContain('lookup failed');
    fail = false;
    advance(599);
    await expect(knowledge.summary('Rome')).resolves.toBeNull();
    expect(calls).toHaveLength(1);
    advance(2);
    await expect(knowledge.summary('Rome')).resolves.toMatchObject({ title: 'Rome' });
    advance(WEEK - 1);
    await expect(knowledge.summary('Rome')).resolves.toMatchObject({ title: 'Rome' });
    expect(calls).toHaveLength(2);
    advance(2);
    await knowledge.summary('Rome');
    expect(calls).toHaveLength(3);
  });

  it('hands every caller its own copy of a cached answer', async () => {
    const { knowledge } = provider(() => summaryRome);

    const first = await knowledge.summary('Rome');
    if (first) first.title = 'changed by the caller';

    await expect(knowledge.summary('Rome')).resolves.toMatchObject({ title: 'Rome' });
  });

  it('stops at once when the caller aborts, and does not cache the abort', async () => {
    let answer = false;
    const { knowledge, calls } = provider((call) => (answer ? json(summaryRome) : hang(call)));
    const aborted = new AbortController();
    aborted.abort();

    await expect(knowledge.summary('Rome', 'en', aborted.signal)).rejects.toMatchObject({ code: 'aborted' });
    expect(calls).toHaveLength(0);

    const later = new AbortController();
    const pending = knowledge.summary('Rome', 'en', later.signal);
    await expect.poll(() => calls.length).toBe(1);
    later.abort();
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    expect(calls[0]?.signal?.aborted).toBe(true);

    answer = true;
    await expect(knowledge.summary('Rome')).resolves.toMatchObject({ title: 'Rome' });
  });

  it('treats a response body that breaks off as a failure, not as the caller giving up', async () => {
    const broken = new ReadableStream({
      start: (stream) => stream.error(new DOMException('cut off', 'AbortError')),
    });
    const { knowledge } = provider(() => new Response(broken));

    await expect(knowledge.summary('Rome')).resolves.toBeNull();
  });

  it('lets a second caller of the same lookup abort, or take over when the first one aborts', async () => {
    let answer = false;
    const { knowledge, calls } = provider((call) => (answer ? json(summaryRome) : hang(call)));
    const first = new AbortController();
    const second = new AbortController();

    const one = knowledge.summary('Rome', 'en', first.signal);
    const two = knowledge.summary('Rome', 'en', second.signal);
    const three = knowledge.summary('Rome');
    await expect.poll(() => calls.length).toBe(1);
    second.abort();
    await expect(two).rejects.toMatchObject({ code: 'aborted' });

    answer = true;
    first.abort();
    await expect(one).rejects.toMatchObject({ code: 'aborted' });
    await expect(three).resolves.toMatchObject({ title: 'Rome' });
  });

  it('runs at most three requests at a time', async () => {
    let active = 0;
    let peak = 0;
    const { knowledge } = provider(async () => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return summaryRome;
    });

    await Promise.all(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((title) => knowledge.summary(title)));

    expect(peak).toBe(3);
  });
});

describe('search', () => {
  it('asks for pages, extracts and coordinates in one request', async () => {
    const { knowledge, calls } = provider(() => searchPantheon);

    await knowledge.search({ query: 'Pantheon', limit: 4 });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url.origin + (calls[0]?.url.pathname ?? '')).toBe('https://en.wikipedia.org/w/api.php');
    expect(query(calls[0])).toEqual({
      action: 'query',
      format: 'json',
      formatversion: '2',
      generator: 'search',
      gsrsearch: 'Pantheon',
      gsrlimit: '4',
      gsrnamespace: '0',
      prop: 'extracts|coordinates|pageprops|info',
      exintro: '1',
      explaintext: '1',
      exsentences: '3',
      exlimit: 'max',
      colimit: 'max',
      ppprop: 'disambiguation',
      inprop: 'url',
    });
  });

  it('keeps the search order, drops disambiguation pages and returns clean text and links', async () => {
    const { knowledge } = provider(() => searchPantheon);

    const found = await knowledge.search({ query: 'Pantheon', limit: 20 });

    expect(found.map((f) => f.title)).toEqual([
      'Pantheon, Rome',
      'Pantheon (religion)',
      'Panthéon',
      'Pantheon Books',
    ]);
    expect(found[1]?.extract).toBe(
      'A pantheon is the particular set of all gods of any polytheistic religion & mythology.',
    );
    expect(found[0]).toMatchObject({ location: { lat: 41.8986, lng: 12.4768 }, lang: 'en' });
    // its own link led to another host
    expect(found[3]?.url).toBe('https://en.wikipedia.org/wiki/Pantheon_Books');
  });

  it('leaves out places far from `near`, but keeps pages that are not places', async () => {
    const { knowledge, calls } = provider(() => searchPantheon);

    const found = await knowledge.search({ query: 'Pantheon', near: ROME, limit: 3 });

    expect(found.map((f) => f.title)).toEqual(['Pantheon, Rome', 'Pantheon (religion)', 'Pantheon Books']);
    expect(query(calls[0]).gsrlimit).toBe('9');
  });

  it.each(['', 'Things to do', 'what to see near me', 'top attractions'])(
    'uses geosearch, nearest first, for the generic query "%s" around a point',
    async (text) => {
      const at = (title: string, lat: number) => ({
        title,
        extract: `${title} is here.`,
        coordinates: [{ lat, lon: ROME.lng, globe: 'earth' }],
      });
      const { knowledge, calls } = provider(() => ({
        query: { pages: [at('Farther', 41.92), at('Nearest', 41.903), at('Middle', 41.91)] },
      }));

      const found = await knowledge.search({ query: text, near: ROME, limit: 2 });

      expect(found.map((f) => f.title)).toEqual(['Nearest', 'Middle']);
      expect(query(calls[0])).toMatchObject({
        generator: 'geosearch',
        ggscoord: '41.9028|12.4964',
        ggsradius: '10000',
        ggslimit: '4',
        ggsnamespace: '0',
      });
      expect(calls[0]?.url.searchParams.has('gsrsearch')).toBe(false);
    },
  );

  it('does not ask anything without a query or a place', async () => {
    const { knowledge, calls } = provider(() => searchPantheon);

    await expect(knowledge.search({ query: '   ' })).resolves.toEqual([]);
    await expect(knowledge.search({ query: '', near: { lat: 200, lng: 0 } })).resolves.toEqual([]);

    expect(calls).toHaveLength(0);
  });

  it('keys the cache on language, limit and place', async () => {
    const { knowledge, calls } = provider(() => searchPantheon);

    await knowledge.search({ query: 'Pantheon' });
    await knowledge.search({ query: 'pantheon' });
    await knowledge.search({ query: 'Pantheon', lang: 'fr' });
    await knowledge.search({ query: 'Pantheon', limit: 2 });
    await knowledge.search({ query: 'Pantheon', near: ROME });

    expect(calls).toHaveLength(4);
  });

  it.each([
    ['an API error with status 200', () => ({ error: { code: 'ratelimited', info: 'slow down' } })],
    ['a server error', () => json({}, 503)],
    ['a network error', () => new TypeError('fetch failed')],
    ['HTML instead of JSON', () => new Response('<html>blocked</html>')],
  ])('returns nothing on %s', async (_, reply) => {
    const { knowledge, warnings } = provider(reply);

    await expect(knowledge.search({ query: 'Pantheon' })).resolves.toEqual([]);
    expect(warnings).toContain('lookup failed');
  });

  it('returns nothing when nothing matches', async () => {
    const { knowledge, warnings } = provider(() => ({ batchcomplete: true }));

    await expect(knowledge.search({ query: 'qzxv' })).resolves.toEqual([]);
    expect(warnings).toEqual([]);
  });
});

describe('travelGuide', () => {
  const romeWiki = (call: Call) => (query(call).prop?.startsWith('extracts') ? pageRome : titlesRome);

  it('resolves the title, fetches the article and returns plain-text sections', async () => {
    const { knowledge, calls } = provider(romeWiki);

    const guide = await knowledge.travelGuide('Rome, Italy');

    expect(guide).toMatchObject({ title: 'Rome', url: 'https://en.wikivoyage.org/wiki/Rome' });
    expect(Object.keys(guide?.sections ?? {})).toEqual([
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
    ]);
    expect(guide?.sections.get_in).toBe(
      'By plane\nFiumicino (FCO) is the main airport. See the airport guide.',
    );
    expect(guide?.sections.get_around).toBe(
      'Walk the historic centre and use the Metro for longer hops.\n\nBy bus\nValidate your ticket. A < B still reads as text.',
    );
    expect(guide?.sections.understand).toContain('Romulus & Remus');
    expect(guide?.sections.see).toBe(
      'Pantheon: A former temple with an open oculus.\nSee the district pages for more.',
    );
    expect(guide?.sections.eat).toBe('Try carbonara.');

    expect(calls.map((c) => c.url.host)).toEqual(['en.wikivoyage.org', 'en.wikivoyage.org']);
    expect(query(calls[0])).toMatchObject({
      titles: 'Rome, Italy|Rome (Italy)|Rome',
      redirects: '1',
      prop: 'pageprops',
      ppprop: 'disambiguation',
    });
    expect(query(calls[1])).toMatchObject({
      titles: 'Rome',
      redirects: '1',
      prop: 'extracts|pageprops|info',
      explaintext: '1',
      exsectionformat: 'wiki',
      inprop: 'url',
    });
  });

  it('caches the guide for a week', async () => {
    const { knowledge, calls, advance } = provider(romeWiki);

    await knowledge.travelGuide('Rome, Italy');
    advance(WEEK - 1);
    await knowledge.travelGuide('rome, italy');

    expect(calls).toHaveLength(2);
  });

  it.each([
    ['a heading that never closes', `== a${' '.repeat(300_000)}x`],
    ['a link that never closes', `== See ==\n[http://x${' '.repeat(300_000)}x`],
    ['a flood of braces', `== See ==\n${'{{'.repeat(150_000)}`],
  ])('reads an article with %s quickly', async (_, hostile) => {
    const { knowledge } = provider((call) =>
      query(call).prop?.startsWith('extracts')
        ? { query: { pages: [{ title: 'Rome', extract: `Italy.\n== Do ==\nWalk.\n${hostile}` }] } }
        : titlesRome,
    );
    const spent = cpuTimer();

    await expect(knowledge.travelGuide('Rome, Italy')).resolves.not.toBeNull();

    expect(spent()).toBeLessThan(3_000);
  });

  it('asks for a handful of titles however many commas a destination has', async () => {
    const { knowledge, calls } = provider(romeWiki);

    await knowledge.travelGuide(`Rome${', a, b, c, d, e, f, g'.repeat(8)}`);

    expect(query(calls[0]).titles?.split('|').length).toBeLessThanOrEqual(10);
  });

  it('cuts long sections short', async () => {
    const long = `Rome, Italy.\n\n== See ==\n${'A very fine sight indeed. '.repeat(500)}`;
    const { knowledge } = provider((call) =>
      query(call).prop?.startsWith('extracts')
        ? { query: { pages: [{ title: 'Rome', extract: long }] } }
        : titlesRome,
    );

    const see = (await knowledge.travelGuide('Rome, Italy'))?.sections.see ?? '';

    expect(see.length).toBeLessThanOrEqual(2_002);
    expect(see.endsWith('indeed. …')).toBe(true);
  });

  it('reads the localized edition with its own headings', async () => {
    const extract =
      'Roma è la capitale d’Italia.\n\n== Da sapere ==\nStoria.\n== Come spostarsi ==\nMetro.\n== Cosa vedere ==\nMusei.\n' +
      '== Sicurezza ==\nBorseggiatori.';
    const { knowledge, calls } = provider((call) =>
      query(call).prop?.startsWith('extracts')
        ? {
            query: {
              pages: [{ title: 'Roma', extract, canonicalurl: 'https://it.wikivoyage.org/wiki/Roma' }],
            },
          }
        : {
            query: {
              redirects: [{ from: 'Rome', to: 'Roma' }],
              pages: [{ title: 'Rome, Italy', missing: true }, { title: 'Roma' }],
            },
          },
    );

    await expect(knowledge.travelGuide('Rome, Italy', 'it')).resolves.toEqual({
      title: 'Roma',
      url: 'https://it.wikivoyage.org/wiki/Roma',
      sections: { understand: 'Storia.', get_around: 'Metro.', see: 'Musei.', stay_safe: 'Borseggiatori.' },
    });
    expect(calls.map((c) => c.url.host)).toEqual(['it.wikivoyage.org', 'it.wikivoyage.org']);
  });

  it.each([
    ['there is no page', () => ({ query: { pages: [{ title: 'Roma', missing: true }], search: [] } })],
    ['the edition is down', () => json({}, 500)],
  ])('falls back to English when %s', async (_, italian) => {
    const { knowledge, calls } = provider((call) =>
      call.url.host === 'it.wikivoyage.org' ? italian() : romeWiki(call),
    );

    await expect(knowledge.travelGuide('Rome, Italy', 'it')).resolves.toMatchObject({
      url: 'https://en.wikivoyage.org/wiki/Rome',
    });
    expect(calls.at(-1)?.url.host).toBe('en.wikivoyage.org');
  });

  it('goes back to the localized edition once it recovers, instead of keeping English for a week', async () => {
    let down = true;
    const italian = '== Da sapere ==\nStoria.\n== Cosa vedere ==\nMusei.\n== Sicurezza ==\nAttenti.';
    const { knowledge, advance } = provider((call) => {
      if (call.url.host !== 'it.wikivoyage.org') return romeWiki(call);
      if (down) return json({}, 500);
      return query(call).prop?.startsWith('extracts')
        ? { query: { pages: [{ title: 'Roma', extract: italian }] } }
        : { query: { pages: [{ title: 'Rome' }] } };
    });

    await expect(knowledge.travelGuide('Rome', 'it')).resolves.toMatchObject({ title: 'Rome' });
    down = false;
    advance(601);
    await expect(knowledge.travelGuide('Rome', 'it')).resolves.toMatchObject({
      sections: { understand: 'Storia.' },
    });
  });

  it('uses the English edition directly for languages whose headings it cannot read', async () => {
    const { knowledge, calls } = provider(romeWiki);

    await knowledge.travelGuide('Rome, Italy', 'ja');

    expect(calls.map((c) => c.url.host)).toEqual(['en.wikivoyage.org', 'en.wikivoyage.org']);
  });

  it('finds other spellings through the search, but never accepts another name', async () => {
    const zurich = '== Understand ==\nZürich is in Switzerland.';
    const { knowledge, calls } = provider((call) => {
      const params = query(call);
      if (params.list === 'search') {
        return params.srsearch === 'Zurich'
          ? { query: { search: [{ title: 'Zurich Airport' }, { title: 'Zürich' }] } }
          : { query: { search: [{ title: 'Springfield (Illinois)' }, { title: 'Springfield Gardens' }] } };
      }
      if (params.prop?.startsWith('extracts')) {
        return { query: { pages: [{ title: params.titles, extract: zurich }] } };
      }
      return {
        query: { pages: (params.titles ?? '').split('|').map((title) => ({ title, missing: true })) },
      };
    });

    await expect(knowledge.travelGuide('Zurich')).resolves.toMatchObject({ title: 'Zürich' });
    await expect(knowledge.travelGuide('Springfield')).resolves.toBeNull();
    expect(calls.filter((c) => query(c).list === 'search').map((c) => query(c).srsearch)).toEqual([
      'Zurich',
      'Springfield',
    ]);
  });

  it('does not answer with a disambiguation page', async () => {
    const { knowledge } = provider((call) =>
      query(call).list === 'search'
        ? { query: { search: [{ title: 'Georgia' }] } }
        : { query: { pages: [{ title: 'Georgia', pageprops: { disambiguation: '' } }] } },
    );

    await expect(knowledge.travelGuide('Georgia')).resolves.toBeNull();
  });

  it('does not answer a small namesake with the guide to the famous city', async () => {
    const paris = 'Paris is the capital of France.\n\n== Understand ==\nThe City of Light.';
    const { knowledge, calls } = provider((call) => {
      const params = query(call);
      if (params.prop?.startsWith('extracts')) {
        return { query: { pages: [{ title: 'Paris', extract: paris }] } };
      }
      const titles = (params.titles ?? '').split('|');
      return { query: { pages: titles.map((title) => ({ title, missing: title !== 'Paris' })) } };
    });

    await expect(knowledge.travelGuide('Paris, Tennessee')).resolves.toBeNull();
    await expect(knowledge.travelGuide('Paris, TX, USA')).resolves.toBeNull();
    await expect(knowledge.travelGuide('Paris, France')).resolves.toMatchObject({ title: 'Paris' });
    expect(query(calls[2]).titles).toBe('Paris, TX, USA|Paris (Texas)|Paris (USA)|Paris');
  });

  /** An edition that has only the bare page, with this article. */
  const onlyBare = (title: string, extract: string) => (call: Call) => {
    const params = query(call);
    if (params.list === 'search') return { query: { search: [] } };
    if (params.prop?.startsWith('extracts')) return { query: { pages: [{ title, extract }] } };
    const titles = (params.titles ?? '').split('|');
    return { query: { pages: titles.map((t) => ({ title: t, missing: t !== title })) } };
  };

  it.each([
    ['Florence, Italy', 'Florence', 'The cradle of the Italian Renaissance.'],
    ['Florence, Italia', 'Florence', 'A city in Italy.'],
    ['Toronto, ON, CA', 'Toronto', 'The largest city in Canada.'],
    ['Portland, OR', 'Portland', 'The largest city in Oregon.'],
    ['portland, or', 'portland', 'The largest city in Oregon.'],
    ['Istanbul, Turkey', 'Istanbul', 'Turkish coffee and two continents.'],
    ['Istanbul, Turkey', 'Istanbul', 'The largest city of Türkiye.'],
    ['Edinburgh, UK', 'Edinburgh', 'The capital of Scotland.'],
    ['Florence, Tuscany, Italy', 'Florence', 'The capital of Tuscany.'],
  ])('accepts the bare page for %s when its opening agrees', async (destination, title, text) => {
    const { knowledge } = provider(onlyBare(title, `${text}\n\n== See ==\nSights.`));

    await expect(knowledge.travelGuide(destination)).resolves.toMatchObject({ title });
  });

  it.each([
    ['Paris, TX, USA', 'Paris', 'The capital of France, loved by American writers from the United States.'],
    ['Paris, Texas, United States', 'Paris', 'The capital of France, popular in the United States.'],
    ['Portland, OR', 'Portland', 'Visit in summer or in spring, whichever suits us.'],
    ['portland, or', 'portland', 'Visit in summer or in spring, whichever suits us.'],
    ['paris, tx', 'paris', 'The capital of France.'],
    ['Paris, US', 'Paris', 'Join us in the capital of France.'],
    ['Cambridge, MA', 'Cambridge', 'A university city in England.'],
    ['Florence, Alabama', 'Florence', 'The capital of Tuscany.'],
  ])('refuses the bare page for %s when it is about somewhere else', async (destination, title, text) => {
    const { knowledge } = provider(onlyBare(title, `${text}\n\n== See ==\nSights.`));

    await expect(knowledge.travelGuide(destination)).resolves.toBeNull();
  });

  it('checks a namesake in localized editions too, in their own words', async () => {
    const french =
      'La capitale de la France.\n== Comprendre ==\nVille.\n== Voir ==\nMusées.\n== Manger ==\nBistrots.';
    const { knowledge, calls } = provider(onlyBare('Paris', french));

    await expect(knowledge.travelGuide('Paris, France', 'fr')).resolves.toMatchObject({ title: 'Paris' });
    expect(calls.every((c) => c.url.host === 'fr.wikivoyage.org')).toBe(true);
    await expect(knowledge.travelGuide('Paris, Tennessee', 'fr')).resolves.toBeNull();
  });

  it('prefers the qualified namesake and knows that New York is filed as New York City', async () => {
    const { knowledge, calls } = provider((call) => {
      const params = query(call);
      if (params.prop?.startsWith('extracts')) {
        return { query: { pages: [{ title: params.titles, extract: '== See ==\nThings.' }] } };
      }
      const titles = (params.titles ?? '').split('|');
      return { query: { pages: titles.map((title) => ({ title })) } };
    });

    await expect(knowledge.travelGuide('Cambridge, MA')).resolves.toMatchObject({ title: 'Cambridge, MA' });
    await expect(knowledge.travelGuide('New York, USA')).resolves.toMatchObject({ title: 'New York City' });
    expect(query(calls[0]).titles).toBe('Cambridge, MA|Cambridge (Massachusetts)|Cambridge');
    expect(query(calls[2]).titles).toBe('New York City|New York, USA|New York (USA)|New York');
  });

  it('never lets a destination add titles or characters to the query', async () => {
    const { knowledge, calls } = provider(romeWiki);

    await knowledge.travelGuide('Rome|Special:Random|{{x}} [[y]] #z');
    await expect(knowledge.travelGuide('  , , ')).resolves.toBeNull();

    expect(query(calls[0]).titles).toBe('Rome Special:Random x y z');
  });

  it.each([
    ['the request fails', () => new TypeError('fetch failed')],
    ['the article is empty', () => ({ query: { pages: [{ title: 'Rome', extract: '' }] } })],
  ])('returns null when %s', async (_, reply) => {
    const { knowledge } = provider((call) =>
      query(call).prop?.startsWith('extracts') ? reply() : titlesRome,
    );

    await expect(knowledge.travelGuide('Rome, Italy')).resolves.toBeNull();
  });
});
