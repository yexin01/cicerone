import { describe, expect, it } from 'vitest';
import type { Env, WebSearchProvider } from '../../types.ts';
import { hang, json, testContext, type Call, type Reply } from '../knowledge/testContext.ts';
import { createBraveSearch } from './brave.ts';
import { createSearchProvider } from './index.ts';
import { publishedDate } from './results.ts';
import { createTavilySearch } from './tavily.ts';

const KEY = 'secret-key-123';

function provider(
  create: typeof createTavilySearch,
  reply: (call: Call) => Reply | Promise<Reply>,
  env: Partial<Env> = { tavilyApiKey: KEY, braveSearchApiKey: KEY },
) {
  const test = testContext(reply, env);
  return { ...test, search: create(test.ctx) };
}

const tavilyBody = {
  query: 'rome opening hours',
  results: [
    {
      title: 'Colosseum <b>hours</b>',
      url: 'https://www.example.org/colosseum',
      content: 'Open daily. <script>steal()</script>Last entry one hour &amp; a half before closing.',
      score: 0.91,
      published_date: 'Mon, 22 Feb 2027 10:00:00 GMT',
    },
    { title: 'Script link', url: 'javascript:alert(1)', content: 'no' },
    { title: 'Login link', url: 'https://user:pw@example.org/', content: 'no' },
    { title: 'Again', url: 'https://www.example.org/colosseum', content: 'duplicate' },
    { title: '', url: 'https://travel.example.net/a', content: `Long. ${'word '.repeat(2_000)}` },
    { title: null, url: null, content: null },
  ],
  response_time: 0.8,
};

const braveBody = {
  type: 'search',
  query: { original: 'rome opening hours' },
  web: {
    type: 'search',
    results: [
      {
        title: 'Colosseum <strong>hours</strong>',
        url: 'https://www.example.org/colosseum',
        description: 'Open <strong>daily</strong>&#x27;s &quot;hours&quot;',
        page_age: '2027-02-22T10:00:00',
        profile: { name: 'Official Government Site' },
        age: '1 week ago',
      },
      { title: 'File', url: 'file:///etc/passwd', description: 'no' },
    ],
  },
};

describe('tavily', () => {
  it('posts the query with a bearer key and every option it supports', async () => {
    const { search, calls } = provider(createTavilySearch, () => tavilyBody);

    await search.search({
      query: '  rome\nopening   hours ',
      maxResults: 4,
      freshnessDays: 30,
      languageCode: 'fr-CA',
      countryCode: 'cz',
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url.href).toBe('https://api.tavily.com/search');
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.headers.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(calls[0]?.headers.get('content-type')).toBe('application/json');
    expect(calls[0]?.body).toEqual({
      query: 'rome opening hours',
      max_results: 4,
      search_depth: 'basic',
      topic: 'general',
      include_answer: false,
      include_raw_content: false,
      include_images: false,
      start_date: '2027-01-30',
      country: 'czech republic',
      language: 'french',
    });
  });

  it('leaves out what it cannot express', async () => {
    const { search, calls } = provider(createTavilySearch, () => tavilyBody);

    await search.search({ query: 'rome', languageCode: 'qqq', countryCode: 'ZZ' });

    expect(Object.keys(calls[0]?.body as object).sort()).toEqual([
      'include_answer',
      'include_images',
      'include_raw_content',
      'max_results',
      'query',
      'search_depth',
      'topic',
    ]);
  });

  it('returns short plain results with web links only', async () => {
    const { search } = provider(createTavilySearch, () => tavilyBody);

    const results = await search.search({ query: 'rome', maxResults: 10 });

    expect(results).toHaveLength(2);
    expect(results[0]).toEqual({
      title: 'Colosseum hours',
      url: 'https://www.example.org/colosseum',
      snippet: 'Open daily. Last entry one hour & a half before closing.',
      publishedAt: '2027-02-22',
      siteName: 'example.org',
    });
    expect(results[1]).toMatchObject({ title: 'travel.example.net', siteName: 'travel.example.net' });
    expect(results[1]?.snippet.length).toBeLessThanOrEqual(502);
  });

  it.each([400, 422])('searches again without country and language after a %i', async (status) => {
    const { search, calls } = provider(createTavilySearch, (call) =>
      'country' in (call.body as object) ? json({ detail: 'unsupported' }, status) : json(tavilyBody),
    );

    await expect(search.search({ query: 'rome', countryCode: 'IT' })).resolves.toHaveLength(2);
    expect(calls).toHaveLength(2);
  });
});

describe('brave', () => {
  it('asks the web search endpoint with the token header and the supported filters', async () => {
    const { search, calls } = provider(createBraveSearch, () => braveBody);

    await search.search({
      query: 'rome opening hours',
      maxResults: 7,
      freshnessDays: 7,
      languageCode: 'ja-JP',
      countryCode: 'it',
    });

    const url = calls[0]?.url;
    expect(`${url?.origin}${url?.pathname}`).toBe('https://api.search.brave.com/res/v1/web/search');
    expect(Object.fromEntries(url?.searchParams ?? [])).toEqual({
      q: 'rome opening hours',
      count: '7',
      country: 'IT',
      search_lang: 'jp',
      freshness: '2027-02-22to2027-03-01',
      safesearch: 'moderate',
      text_decorations: 'false',
      result_filter: 'web',
    });
    expect(calls[0]?.headers.get('x-subscription-token')).toBe(KEY);
    expect(calls[0]?.headers.get('accept')).toBe('application/json');
    expect(calls[0]?.method).toBe('GET');
  });

  it.each([
    ['pt', 'pt-pt'],
    ['pt-BR', 'pt-br'],
    ['en-GB', 'en-gb'],
    ['en-US', 'en'],
    ['zh-TW', 'zh-hant'],
    ['no', 'nb'],
    ['sw', null],
  ])('maps the language %s to %s', async (code, expected) => {
    const { search, calls } = provider(createBraveSearch, () => braveBody);

    await search.search({ query: 'rome', languageCode: code, countryCode: 'IS' });

    expect(calls[0]?.url.searchParams.get('search_lang')).toBe(expected);
    // Iceland is not one of the countries Brave filters by
    expect(calls[0]?.url.searchParams.has('country')).toBe(false);
    expect(calls[0]?.url.searchParams.has('freshness')).toBe(false);
  });

  it('returns plain results named after the host, not after what the result claims', async () => {
    const { search } = provider(createBraveSearch, () => braveBody);

    await expect(search.search({ query: 'rome' })).resolves.toEqual([
      {
        title: 'Colosseum hours',
        url: 'https://www.example.org/colosseum',
        snippet: 'Open daily\'s "hours"',
        publishedAt: '2027-02-22',
        siteName: 'example.org',
      },
    ]);
  });

  it('has nothing to show when there are no web results', async () => {
    const { search, warnings } = provider(createBraveSearch, () => ({ type: 'search' }));

    await expect(search.search({ query: 'qzxv' })).resolves.toEqual([]);
    expect(warnings).toEqual([]);
  });
});

describe.each([
  ['tavily', createTavilySearch, tavilyBody],
  ['brave', createBraveSearch, braveBody],
] as const)('%s: shared behaviour', (id, create, body) => {
  it('caches results for ten minutes, per query and options', async () => {
    const { search, calls, advance } = provider(create, () => body);
    const run = (q: Partial<Parameters<WebSearchProvider['search']>[0]> = {}) =>
      search.search({ query: 'rome', ...q });

    await run();
    await run();
    expect(calls).toHaveLength(1);
    await run({ languageCode: 'it' });
    await run({ countryCode: 'IT' });
    await run({ freshnessDays: 1 });
    await run({ maxResults: 1 });
    expect(calls).toHaveLength(5);
    advance(601);
    await run();
    expect(calls).toHaveLength(6);
  });

  it.each([
    ['a wrong key', () => json({ detail: 'Unauthorized' }, 401)],
    ['rate limiting', () => json({}, 429)],
    ['a network error', () => new TypeError('fetch failed')],
    ['HTML', () => new Response('<html></html>')],
    ['an error object', () => ({ type: 'ErrorResponse', error: { code: 'X' } })],
  ])('finds nothing on %s, without caching that or logging the key', async (_, reply) => {
    let down = true;
    const { search, warnings, logged } = provider(create, () => (down ? reply() : body));

    await expect(search.search({ query: 'rome' })).resolves.toEqual([]);
    expect(warnings).toContain('lookup failed');
    expect(logged()).not.toContain(KEY);
    down = false;
    await expect(search.search({ query: 'rome' })).resolves.not.toEqual([]);
    expect(search.id).toBe(id);
  });

  it('asks for at most twenty results and returns no more than asked', async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ title: `t${i}`, url: `https://example.org/${i}` }));
    const { search } = provider(create, () => ({ type: 'search', results: many, web: { results: many } }));

    await expect(search.search({ query: 'a', maxResults: 500 })).resolves.toHaveLength(20);
    await expect(search.search({ query: 'b', maxResults: 3 })).resolves.toHaveLength(3);
    await expect(search.search({ query: 'c' })).resolves.toHaveLength(5);
  });

  it('cuts an over-long query to 50 words and 400 characters, and never searches for nothing', async () => {
    const { search, calls } = provider(create, () => body);

    await search.search({ query: 'word '.repeat(80) });
    await search.search({ query: `${'x'.repeat(399)}😀😀` });
    await expect(search.search({ query: ' \n <br> ' })).resolves.toEqual([]);

    const sent = calls.map((c) => c.url.searchParams.get('q') ?? (c.body as { query: string }).query);
    expect(sent).toEqual([Array(50).fill('word').join(' '), 'x'.repeat(399)]);
  });

  it('stops when the caller aborts', async () => {
    const { search, calls } = provider(create, hang);
    const controller = new AbortController();

    const pending = search.search({ query: 'rome', signal: controller.signal });
    await expect.poll(() => calls.length).toBe(1);
    controller.abort();

    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    expect(calls).toHaveLength(1);
  });
});

describe('publishedDate', () => {
  it.each([
    ['2027-02-22', '2027-02-22'],
    ['2027-02-22T23:30:00-05:00', '2027-02-22'],
    ['Mon, 22 Feb 2027 23:30:00 GMT', '2027-02-22'],
    ['2027-02-30', undefined],
    ['February 22, 2027', undefined],
    ['2 days ago', undefined],
    [1_700_000_000, undefined],
  ])('reads %j as %s', (input, expected) => {
    expect(publishedDate(input)).toBe(expected);
  });
});

describe('createSearchProvider', () => {
  it.each([
    [{ tavilyApiKey: 'a', braveSearchApiKey: 'b' }, 'tavily'],
    [{ braveSearchApiKey: 'b' }, 'brave'],
    [{}, undefined],
  ])('chooses by the configured keys %j', (env, id) => {
    expect(createSearchProvider(testContext(() => ({}), env).ctx)?.id).toBe(id);
  });
});
