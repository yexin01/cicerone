/**
 * The brief on the real Gemini provider (with a fake SDK client), which refuses, repairs, aborts
 * and times out differently from the demo model.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BriefResponseSchema, type BriefRequest } from '../../../shared/api.ts';
import { createGeminiProvider } from '../../providers/llm/gemini.ts';
import {
  apiError,
  createFakeGemini,
  reply,
  testContext,
  textReply,
  type Handler,
  type Recorded,
} from '../../providers/llm/__fixtures__/fakeGemini.ts';
import { toGeminiSchema } from '../../providers/llm/schema.ts';
import { createTestDeps } from '../../testing.ts';
import { buildBrief } from './brief.ts';
import { ComposeSchema } from './compose.ts';
import { IdeasSchema, inspire } from './inspire.ts';

const rome: BriefRequest = { destination: 'Rome', startDate: '2027-04-23', endDate: '2027-05-02' };

const isLive = (request: Recorded) => (request.config.tools ?? []).length > 0;
const notes = textReply(JSON.stringify({ summary: 'Model notes.', packing: ['Sunglasses'] }));
const HTML = '<div class="suggestions">rome strike</div>';
const grounded = reply([{ text: 'Strike on 27 April.\n' }], {
  groundingMetadata: {
    groundingChunks: [{ web: { uri: 'https://news.example/a', title: 'news.example' } }],
    webSearchQueries: ['rome strike'],
    searchEntryPoint: { renderedContent: HTML },
  },
});

/** Demo data providers around the real model provider, which shares their cache as in production. */
function setup(handler: Handler) {
  const fake = createFakeGemini(handler);
  const { ctx } = testContext();
  const llm = createGeminiProvider(ctx, { client: fake.client, retryBaseMs: 1 });
  const deps = createTestDeps({ llm, cache: ctx.cache, search: null });
  const calls = () => ({
    live: fake.requests.filter(isLive).length,
    compose: fake.requests.filter((r) => !isLive(r)).length,
  });
  return { deps, fake, calls };
}

async function brief(deps: ReturnType<typeof setup>['deps']) {
  const result = await buildBrief(deps, rome, new AbortController().signal);
  expect(BriefResponseSchema.safeParse(result).error).toBeUndefined();
  return result;
}

afterEach(() => vi.useRealTimers());

describe('the brief on the Gemini provider', () => {
  it('passes the grounded answer and its sources through', async () => {
    const { deps, fake, calls } = setup((r) => (isLive(r) ? grounded : notes));
    const { brief: stored, live } = await brief(deps);
    expect(stored).toMatchObject({ summary: 'Model notes.', packing: ['Sunglasses'] });
    expect(live).toMatchObject({
      text: 'Strike on 27 April.\n',
      grounding: {
        sources: [{ title: 'news.example', url: 'https://news.example/a', domain: 'news.example' }],
        searchQueries: ['rome strike'],
        searchEntryPointHtml: HTML,
      },
    });
    expect(calls()).toEqual({ live: 1, compose: 1 });
    expect(fake.requests.find(isLive)?.config.tools).toEqual([{ googleSearch: {} }]);
  });

  it('leaves live updates out when the key cannot ground, and does not keep asking', async () => {
    const { deps, calls } = setup((r) =>
      isLive(r) ? apiError(400, 'Google Search grounding is not supported for this API key.') : notes,
    );
    const first = await brief(deps);
    expect(first.live).toBeUndefined();
    expect(first.brief.summary).toBe('Model notes.');
    const tries = calls().live;
    expect((await brief(deps)).live).toBeUndefined();
    // the provider remembers the refusal, so the second brief sends nothing for it
    expect(calls()).toEqual({ live: tries, compose: 1 });
  });

  it.each([429, 503])('keeps the brief when the live call fails with %i', async (status) => {
    const { deps } = setup((r) => (isLive(r) ? apiError(status, 'Busy.') : notes));
    const result = await brief(deps);
    expect(result.live).toBeUndefined();
    expect(result.brief).toMatchObject({ summary: 'Model notes.', countryName: 'Italy' });
  });

  it('falls back to the facts when the reply cannot be repaired, without a loop of its own', async () => {
    const { deps, calls } = setup((r) => (isLive(r) ? grounded : textReply('not json')));
    const result = await brief(deps);
    expect(result.brief).toMatchObject({ countryName: 'Italy' });
    expect(result.brief.summary).toContain('capital of Italy');
    expect(result.live).toBeDefined();
    // the provider's one repair, nothing on top
    expect(calls().compose).toBe(2);
  });

  it('stops quietly when the client leaves', async () => {
    const controller = new AbortController();
    const { deps, fake } = setup((r) => {
      if (!isLive(r)) controller.abort();
      return 'hang';
    });
    await expect(buildBrief(deps, rome, controller.signal)).rejects.toMatchObject({ code: 'aborted' });
    expect(fake.requests).toHaveLength(2);
    expect(fake.requests.every((r) => r.signal?.aborted)).toBe(true);
  });

  it('does not wait for the provider’s own turn timeout', async () => {
    const realSetTimeout = setTimeout;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { deps, fake } = setup(() => 'hang');
    let done = false;
    const pending = buildBrief(deps, rome, new AbortController().signal).finally(() => (done = true));
    // a minute of fake time, which is less than the provider's own limit for one turn
    for (let passed = 0; passed < 55_000; passed += 500) {
      // a real pause, for the hashing and the provider's model lookup
      await new Promise((resolve) => realSetTimeout(resolve, 3));
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(done).toBe(true);
    const result = await pending;
    expect(result.live).toBeUndefined();
    expect(result.brief).toMatchObject({ countryName: 'Italy', emergencyNumber: '112' });
    expect(fake.requests.every((r) => r.signal?.aborted)).toBe(true);
  });
});

describe('the model schemas', () => {
  it('survive the conversion to what Gemini accepts', () => {
    expect(toGeminiSchema(ComposeSchema)).toMatchObject({ type: 'object', required: ['summary'] });
    expect(toGeminiSchema(IdeasSchema)).toMatchObject({ type: 'object', required: ['ideas'] });
  });

  it('parse an idea reply from the real provider', async () => {
    const { deps } = setup(() =>
      textReply(
        JSON.stringify({
          ideas: [{ destination: 'Lisbon', country: 'Portugal', tagline: 'Hills', why: 'Food.' }],
        }),
      ),
    );
    const { ideas } = await inspire(deps, {}, new AbortController().signal);
    expect(ideas.map((i) => i.destination)).toEqual(['Lisbon']);
  });
});
