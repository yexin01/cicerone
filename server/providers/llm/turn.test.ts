/** Error mapping, retries, timeouts and cancellation. */
import { BlockedReason, FinishReason, type ApiError, type GenerateContentResponse } from '@google/genai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LlmError,
  type LlmErrorCode,
  type LlmProvider,
  type LlmStreamEvent,
  type LlmTextResult,
} from '../../types.ts';
import {
  apiError,
  chunk,
  collect,
  createFakeGemini,
  errorInfo,
  failingStream,
  jsonApiError,
  notFound,
  quotaFailure,
  reply,
  retryInfo,
  script,
  setup,
  testContext,
  textReply,
  zeroQuota,
  type Outcome,
} from './__fixtures__/fakeGemini.ts';
import { createGeminiProvider } from './gemini.ts';
import { AppError } from '../../lib/errors.ts';

const ask = { tier: 'fast' as const, prompt: 'the secret plan of the traveler' };
const ok = () => textReply('ok');

afterEach(() => vi.useRealTimers());

async function failure(promise: Promise<unknown>): Promise<LlmError> {
  const err = await promise.then(
    () => expect.fail('expected a rejection'),
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(LlmError);
  return err as LlmError;
}

describe('error mapping', () => {
  const upstreamBody = 'UPSTREAM-BODY for test-gemini-key';
  const blocked = () => reply([], { promptFeedback: { blockReason: BlockedReason.SAFETY } });
  const finished = (finishReason: FinishReason) => () => textReply('partial', { finishReason });

  // three models serve this tier: of a busy one at most two calls, and at most two retries altogether;
  // then, as none of them can be asked, one is waited for three times
  it.each<[string, () => Outcome, LlmErrorCode, boolean, number]>([
    ['429', () => apiError(429, upstreamBody), 'rate_limited', true, 8],
    [
      '429 with a retry delay longer than the turn',
      () => apiError(429, upstreamBody, [retryInfo('90s')]),
      'rate_limited',
      true,
      3,
    ],
    [
      '429 daily quota',
      () => apiError(429, upstreamBody, [quotaFailure('200', 'GenerateRequestsPerDayPerProjectPerModel')]),
      'rate_limited',
      false,
      3,
    ],
    ['503', () => apiError(503, 'The model is overloaded.'), 'overloaded', true, 8],
    ['500', () => apiError(500, upstreamBody), 'upstream', true, 8],
    ['504', () => apiError(504, upstreamBody), 'timeout', true, 5],
    ['network', () => new TypeError('fetch failed'), 'upstream', true, 3],
    ['400', () => apiError(400, upstreamBody), 'upstream', false, 1],
    ['401', () => apiError(401, upstreamBody), 'upstream', false, 1],
    [
      'bad key',
      () => apiError(400, 'API key not valid.', [errorInfo('API_KEY_INVALID')]),
      'upstream',
      false,
      1,
    ],
    [
      'a bug',
      () => new TypeError(`cannot read properties of undefined ${upstreamBody}`),
      'upstream',
      false,
      1,
    ],
    // no model and no wait helps when the account itself is refused
    ['a leaked key', () => apiError(403, 'Your API key was reported as leaked.'), 'upstream', false, 1],
    [
      'a project without access',
      () => apiError(403, 'Your project has been denied access. Please contact support.'),
      'upstream',
      false,
      1,
    ],
    ['used-up credits', () => apiError(429, 'Your prepayment credits are depleted.'), 'upstream', false, 1],
    [
      'a reached spending cap',
      () => apiError(429, 'Your project has exceeded its monthly spending cap.'),
      'upstream',
      false,
      1,
    ],
    ['499', () => apiError(499, 'The operation was cancelled.'), 'timeout', true, 5],
    ['a blocked prompt', blocked, 'safety_blocked', false, 1],
    ['SAFETY', finished(FinishReason.SAFETY), 'safety_blocked', false, 1],
    ['PROHIBITED_CONTENT', finished(FinishReason.PROHIBITED_CONTENT), 'safety_blocked', false, 1],
    ['BLOCKLIST', finished(FinishReason.BLOCKLIST), 'safety_blocked', false, 1],
    ['SPII', finished(FinishReason.SPII), 'safety_blocked', false, 1],
    // after an odd reply or an empty one the same model gets exactly one more attempt
    ['RECITATION', finished(FinishReason.RECITATION), 'upstream', true, 4],
    ['an empty candidate', () => reply([]), 'upstream', true, 4],
    ['no candidate at all', () => Object.assign(textReply('x'), { candidates: [] }), 'upstream', true, 5],
    [
      'nothing but the output limit',
      () => reply([], { finishReason: FinishReason.MAX_TOKENS }),
      'upstream',
      false,
      1,
    ],
  ])('maps %s', async (_name, outcome, code, retryable, attempts) => {
    const { llm, requests, lines } = setup(() => outcome());
    const err = await failure(llm.generateText(ask));
    expect(err).toMatchObject({ code, retryable });
    expect(requests).toHaveLength(attempts);
    // neither the upstream body nor the key nor the prompt leaves the provider
    const exposed = `${err.message} ${String(err.stack)} ${String(err.cause)} ${lines.join('\n')}`;
    expect(exposed).not.toContain('test-gemini-key');
    expect(exposed).not.toContain('secret plan');
    expect(`${err.message} ${String(err.cause)}`).not.toContain('UPSTREAM-BODY');
  });

  it.each<[string, ApiError, LlmErrorCode, boolean, number]>([
    ['a long retry delay', jsonApiError(429, 'x', [retryInfo('90s')]), 'rate_limited', true, 3],
    [
      'a daily quota',
      jsonApiError(429, 'x', [quotaFailure('50', 'GenerateRequestsPerDayPerProject')]),
      'rate_limited',
      false,
      3,
    ],
    ['a refused key', jsonApiError(400, 'x', [errorInfo('API_KEY_INVALID')]), 'upstream', false, 1],
    ['overload', jsonApiError(503, 'The model is overloaded.'), 'overloaded', true, 8],
  ])('reads %s from a JSON answer too', async (_name, error, code, retryable, attempts) => {
    const { llm, requests } = setup(() => error);
    await expect(collect(llm.streamText(ask))).rejects.toMatchObject({ code, retryable });
    expect(requests).toHaveLength(attempts);
  });

  it('logs one line per call with timing and tokens, and no content', async () => {
    const usageMetadata = { promptTokenCount: 7, candidatesTokenCount: 2, totalTokenCount: 9 };
    const { llm, logs, lines } = setup(
      script(apiError(503), textReply('a private answer', { usage: usageMetadata })),
    );
    await llm.generateText({ ...ask, system: 'private instructions', purpose: 'planner.research' });
    const calls = logs().filter((line) => line.msg === 'llm call');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      level: 'info',
      provider: 'gemini',
      op: 'generateText',
      purpose: 'planner.research',
      tier: 'fast',
      model: 'gemini-helium',
      asked: { 'gemini-helium': 2 },
      outcome: 'ok',
      steps: 1,
      retries: 1,
      inputTokens: 7,
      outputTokens: 2,
      totalTokens: 9,
    });
    expect(calls[0]!.ms).toBeTypeOf('number');
    expect(calls[0]!.firstWordMs).toBeTypeOf('number');
    expect(lines.join()).not.toMatch(/private|secret plan/);
  });

  it('counts what replies of no use have cost', async () => {
    const usage = { promptTokenCount: 7, candidatesTokenCount: 1, totalTokenCount: 8 };
    const { llm, logs } = setup(script(reply([], { usage }), textReply('ok', { usage })));
    expect((await llm.generateText(ask)).usage).toMatchObject({ totalTokens: 16 });
    expect(logs().find((line) => line.msg === 'llm call')).toMatchObject({
      inputTokens: 14,
      outputTokens: 2,
    });
  });

  it.each([
    ['a time limit of the caller', new AppError('timeout', 'Too long.'), 'warn', 'timeout'],
    ['a time limit of the platform', new DOMException('Too long.', 'TimeoutError'), 'warn', 'timeout'],
    ['somebody who left', undefined, 'info', 'aborted'],
  ])('logs a request that %s ended as what it was', async (_name, reason, level, outcome) => {
    const { llm, logs } = setup(() => 'hang');
    const controller = new AbortController();
    const result = failure(llm.generateText({ ...ask, signal: controller.signal }));
    controller.abort(reason);
    await result;
    expect(logs().find((line) => line.msg === 'llm call')).toMatchObject({ level, outcome });
  });

  it('keeps echoed request content out of the logged detail', async () => {
    const echo = `Invalid value "${'the whole prompt of the traveler '.repeat(3)}" at https://x.example/v?q=1`;
    const { llm, logs } = setup(() => apiError(400, echo));
    await failure(llm.generateText(ask));
    const [call] = logs().filter((line) => line.msg === 'llm call');
    expect(call).toMatchObject({ level: 'warn', outcome: 'upstream', status: 400, model: 'gemini-helium' });
    expect(call!.detail).toBe('Invalid value "…" at <url>');
  });
});

describe('retries', () => {
  it('succeeds after transient failures', async () => {
    const { llm, requests } = setup(script(apiError(503), apiError(429, 'slow down', [retryInfo('0s')]), ok));
    expect((await llm.generateText(ask)).text).toBe('ok');
    expect(requests).toHaveLength(3);
  });

  it('waits as long as a short retry delay asks', async () => {
    vi.useFakeTimers();
    const { llm, requests } = setup(script(apiError(429, 'slow down', [retryInfo('5s')]), ok));
    const result = llm.generateText(ask);
    await vi.advanceTimersByTimeAsync(4900);
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(requests).toHaveLength(2);
    await expect(result).resolves.toMatchObject({ text: 'ok' });
  });

  // some answers name the delay in their text only
  it.each([
    ['Quota exceeded. Please retry in 5s.', 5000],
    ['Quota exceeded.\nPlease retry in 4.25s.', 4250],
    ['Please retry in 2100ms.', 2100],
  ])('reads the delay from "%s"', async (message, ms) => {
    vi.useFakeTimers();
    const { llm, requests } = setup(script(apiError(429, message), ok));
    const result = llm.generateText(ask);
    await vi.advanceTimersByTimeAsync(ms - 100);
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    await expect(result).resolves.toMatchObject({ text: 'ok' });
  });

  it.each([
    ['of hours', 'Please retry in 11h23m7.5s.', {}],
    // the next model would have answered by then
    ['longer than an answer takes', 'Please retry in 7s.', { thinking: 'off' as const }],
  ])('does not wait for a delay %s', async (_name, message, extra) => {
    const { llm, models } = setup(script(apiError(429, message), ok));
    await llm.generateText({ ...ask, ...extra });
    expect(models()).toEqual(['gemini-helium', 'gemini-4-hydrogen']);
  });

  it('takes three lost connections in a row for a lost network, whatever else was tried before', async () => {
    const lost = () => new TypeError('fetch failed');
    const once = setup(script(apiError(503), apiError(503), apiError(503), lost(), ok));
    await expect(once.llm.generateText(ask)).resolves.toMatchObject({ text: 'ok' });
    const down = setup(script(apiError(503), apiError(503), lost(), lost(), lost(), ok));
    expect(await failure(down.llm.generateText(ask))).toMatchObject({ code: 'upstream', retryable: true });
    expect(down.requests).toHaveLength(5);
    // a word in between shows that the network is there
    const broken = failingStream([chunk([{ text: 'Hel' }])], new TypeError('terminated'));
    const there = setup(script(lost(), lost(), broken, ok));
    await expect(there.llm.generateText(ask)).resolves.toMatchObject({ text: 'ok' });
  });

  async function streamed(handler: () => Outcome) {
    const fake = setup(handler);
    const deltas: string[] = [];
    let error: unknown;
    try {
      for await (const event of fake.llm.streamText(ask)) {
        if (event.type === 'text-delta') deltas.push(event.text);
      }
    } catch (err) {
      error = err;
    }
    return { ...fake, deltas, error };
  }

  it('retries a stream that fails before any text', async () => {
    const attempts = script(
      failingStream([], apiError(503)),
      [chunk([{ text: 'thinking', thought: true }])],
      [textReply('ok')],
    );
    const { requests, deltas, error } = await streamed(() => attempts({} as never) as Outcome);
    expect(error).toBeUndefined();
    expect(deltas).toEqual(['ok']);
    expect(requests).toHaveLength(3);
  });

  it.each<[string, Error | undefined]>([
    ['breaks', apiError(503)],
    ['drops', new TypeError('terminated')],
    ['just ends', undefined],
  ])('never retries once text is out and the stream %s', async (_name, error) => {
    const chunks: GenerateContentResponse[] = [chunk([{ text: 'Hel' }])];
    const result = await streamed(() => (error ? failingStream(chunks, error) : chunks));
    expect(result.requests).toHaveLength(1);
    expect(result.deltas).toEqual(['Hel']);
    expect(result.error).toBeInstanceOf(LlmError);
  });
});

describe('a model that cannot serve now', () => {
  const NEON = 'gemini-4-neon';
  const CARBON = 'gemini-4-carbon';
  const HELIUM = 'gemini-helium';
  const HYDROGEN = 'gemini-4-hydrogen';
  const smart = { tier: 'smart' as const, prompt: 'x' };
  const START = new Date('2027-01-01T00:00:00Z');
  const later = (seconds: number) => vi.setSystemTime(new Date(START.getTime() + seconds * 1000));

  const overloaded = () => apiError(503, 'The model is overloaded. Please try again later.');
  const usedUp = () =>
    apiError(429, 'You exceeded your current quota.', [
      quotaFailure('250', 'GenerateRequestsPerDayPerProjectPerModel'),
      // sent along with a daily quota as well, where it means nothing
      retryInfo('3s'),
    ]);
  const perMinute = () =>
    apiError(429, 'You exceeded your current quota.', [
      quotaFailure('10', 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier'),
      retryInfo('38s'),
    ]);
  /** Answers like the real API: what a model is told to fail with, or `ok`. */
  const world = (failing: Record<string, () => Error>) => (request: { model: string }) =>
    failing[request.model]?.() ?? ok();

  const ways: [string, (llm: LlmProvider) => Promise<LlmTextResult>][] = [
    ['generateText', (llm) => llm.generateText(smart)],
    [
      'streamText',
      async (llm) => {
        const last = (await collect(llm.streamText(smart))).at(-1);
        return last?.type === 'finish' ? last.result : expect.fail('no finish event');
      },
    ],
  ];

  it.each(ways)('hands an overloaded model over after one retry (%s)', async (_name, call) => {
    const { llm, models, logs } = setup(world({ [NEON]: overloaded }));
    expect(await call(llm)).toMatchObject({ text: 'ok', model: CARBON });
    expect(models()).toEqual([NEON, NEON, CARBON]);
    expect(logs().filter((line) => line.msg === 'gemini: passing over a busy model')).toMatchObject([
      { level: 'warn', tier: 'smart', model: NEON, reason: 'overloaded', status: 503 },
    ]);
  });

  it.each(ways)('hands a used-up daily quota over at once (%s)', async (_name, call) => {
    const { llm, models } = setup(world({ [NEON]: usedUp }));
    expect(await call(llm)).toMatchObject({ text: 'ok', model: CARBON });
    expect(models()).toEqual([NEON, CARBON]);
  });

  it('serves a key without billing from the models it may use, whatever each is out of', async () => {
    const free = { [NEON]: zeroQuota, [CARBON]: zeroQuota, [HELIUM]: perMinute };
    const { llm, models } = setup(world(free));
    expect(await llm.generateText(smart)).toMatchObject({ model: HYDROGEN });
    expect(models()).toEqual([NEON, CARBON, HELIUM, HYDROGEN]);
  });

  it('goes back to an overloaded model after a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START });
    const failing: Record<string, () => Error> = { [NEON]: overloaded };
    const { llm, models } = setup(world(failing));
    await llm.generateText(smart);
    later(59);
    await llm.generateText(smart);
    expect(models().splice(0)).toEqual([NEON, NEON, CARBON, CARBON]);
    delete failing[NEON];
    later(61);
    expect(await llm.generateText(smart)).toMatchObject({ model: NEON });
  });

  it('looks at a used-up daily quota once an hour', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START });
    const { llm, models } = setup(world({ [NEON]: usedUp }));
    for (const minute of [0, 1, 59, 61]) {
      later(minute * 60);
      expect(await llm.generateText(smart)).toMatchObject({ model: CARBON });
    }
    expect(models()).toEqual([NEON, CARBON, CARBON, CARBON, NEON, CARBON]);
  });

  it('leaves a rate-limited model alone for as long as it asks', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START });
    const { llm, models } = setup(world({ [NEON]: perMinute }));
    for (const second of [0, 37, 39]) {
      later(second);
      await llm.generateText(smart);
    }
    expect(models()).toEqual([NEON, CARBON, CARBON, NEON, CARBON]);
  });

  it('reports the overload, not the fallbacks this key cannot use', async () => {
    const { llm } = setup(
      world({
        [NEON]: overloaded,
        [CARBON]: zeroQuota,
        [HELIUM]: () => notFound(HELIUM),
        [HYDROGEN]: usedUp,
      }),
    );
    expect(await failure(llm.generateText(smart))).toMatchObject({ code: 'overloaded', retryable: true });
  });

  it('gives up within a dozen calls and half a minute when every model is overloaded', async () => {
    vi.useFakeTimers();
    const context = testContext();
    const fake = createFakeGemini(overloaded, ['gemini-3.8-flash', 'gemini-3.6-flash', HELIUM]);
    // the real waiting times, not the shortened ones of the other tests
    const llm = createGeminiProvider(context.ctx, { client: fake.client }) as LlmProvider;
    const started = Date.now();
    const result = failure(llm.generateText(smart));
    await vi.runAllTimersAsync();
    expect(await result).toMatchObject({ code: 'overloaded', retryable: true });
    const extras = ['gemini-3.8-flash', 'gemini-3.6-flash'];
    const asked = fake.models();
    expect(asked.slice(0, 8)).toEqual([NEON, NEON, CARBON, CARBON, HELIUM, HYDROGEN, ...extras]);
    // then those that were busy first are waited for, a little longer each time
    expect(asked).toHaveLength(11);
    expect(Date.now() - started).toBeGreaterThan(6000);
    expect(Date.now() - started).toBeLessThan(30_000);
  });

  it('asks one that rests before it gives up', async () => {
    const failing: Record<string, () => Error> = { [NEON]: overloaded };
    const { llm, models } = setup(world(failing));
    await llm.generateText(smart);
    const before = models().length;
    delete failing[NEON];
    for (const model of [CARBON, HELIUM, HYDROGEN]) failing[model] = overloaded;
    expect(await llm.generateText(smart)).toMatchObject({ text: 'ok', model: NEON });
    expect(models().slice(before)).toEqual([CARBON, CARBON, HELIUM, HELIUM, HYDROGEN, NEON]);
  });

  it('leaves one that is out of quota in peace even then', async () => {
    const failing: Record<string, () => Error> = { [NEON]: usedUp, [CARBON]: perMinute };
    const { llm, models } = setup(world(failing));
    await llm.generateText(smart);
    const before = models().length;
    for (const model of [HELIUM, HYDROGEN]) failing[model] = overloaded;
    expect(await failure(llm.generateText(smart))).toMatchObject({ code: 'overloaded' });
    const asked = models().slice(before);
    expect(asked.slice(0, 4)).toEqual([HELIUM, HELIUM, HYDROGEN, HYDROGEN]);
    // waiting is for those that were busy just now, not for one that is out of quota
    expect(asked.slice(4).filter((model) => model !== HELIUM && model !== HYDROGEN)).toEqual([]);
    expect(asked).toHaveLength(7);
  });

  it('still asks when every model is out of quota, the one that is back first at the head', async () => {
    const failing: Record<string, () => Error> = {
      [NEON]: usedUp,
      [CARBON]: perMinute,
      [HELIUM]: usedUp,
      [HYDROGEN]: usedUp,
    };
    vi.useFakeTimers();
    const { llm, models } = setup(world(failing));
    const first = failure(llm.generateText(smart));
    await vi.runAllTimersAsync();
    await first;
    const before = models().length;
    delete failing[CARBON];
    expect(await llm.generateText(smart)).toMatchObject({ model: CARBON });
    expect(models().slice(before)).toEqual([CARBON]);
  });

  it('does not pass on a request that is itself at fault', async () => {
    const { llm, models } = setup(() => apiError(400, 'Invalid value at contents[0].'));
    await failure(llm.generateText(smart));
    await failure(llm.generateText(smart));
    expect(models()).toEqual([NEON, NEON]);
  });

  it.each<[string, () => Outcome, number]>([
    ['nothing', () => reply([]), 2],
    ['a call it cannot spell', () => reply([], { finishReason: FinishReason.MALFORMED_FUNCTION_CALL }), 2],
    ['half an answer', () => [chunk([])], 3],
  ])('hands over a request that it makes %s of, and is still the first choice', async (_name, odd, calls) => {
    let isOdd = true;
    const { llm, models } = setup(({ model }) => (model === NEON && isOdd ? odd() : ok()));
    expect(await llm.generateText(smart)).toMatchObject({ text: 'ok', model: CARBON });
    expect(models()).toEqual([...Array.from({ length: calls }, () => NEON), CARBON]);
    isOdd = false;
    expect(await llm.generateText(smart)).toMatchObject({ model: NEON });
  });

  it('asks no further models for a request that all of its own make nothing of', async () => {
    const { llm, models, listCalls } = setup(() => reply([]), { listed: ['gemini-3.8-flash'] });
    expect(await failure(llm.generateText(smart))).toMatchObject({ code: 'upstream' });
    expect(models()).toEqual([NEON, NEON, CARBON, HELIUM, HYDROGEN]);
    expect(listCalls()).toBe(0);
  });

  it('blames a model for an internal error only once another has served the same request', async () => {
    const internal = () => apiError(500, 'An internal error has occurred.');
    const refused = () => apiError(400, 'Invalid value at contents[0].');
    const nobodyServes = setup(world({ [NEON]: internal, [CARBON]: refused }));
    await failure(nobodyServes.llm.generateText(smart));
    await failure(nobodyServes.llm.generateText(smart));
    expect(nobodyServes.models()).toEqual([NEON, NEON, CARBON, NEON, NEON, CARBON]);

    const oneFails = setup(world({ [NEON]: internal }));
    await oneFails.llm.generateText(smart);
    await oneFails.llm.generateText(smart);
    expect(oneFails.models()).toEqual([NEON, NEON, CARBON, CARBON]);
  });

  it('holds an overload during a grounded request against such requests only', async () => {
    const outcomes = [overloaded, overloaded, ok, ok, ok];
    const { llm, models } = setup(() => outcomes.shift()!());
    const grounded = { ...smart, grounding: { googleSearch: true } };
    await llm.generateText(grounded);
    await llm.generateText(grounded);
    await llm.generateText(smart);
    expect(models()).toEqual([NEON, NEON, CARBON, CARBON, NEON]);
  });

  it('turns from a model the owner chose to the usual ones', async () => {
    const env = { geminiModelSmart: 'gemini-5-flash' };
    const { llm, models } = setup(world({ 'gemini-5-flash': overloaded }), { env });
    expect(await llm.generateText(smart)).toMatchObject({ model: NEON });
    expect(models()).toEqual(['gemini-5-flash', 'gemini-5-flash', NEON]);
  });

  it('stays with its model once text is out', async () => {
    const { llm, models } = setup(() => failingStream([chunk([{ text: 'Hel' }])], overloaded()));
    const events: LlmStreamEvent[] = [];
    const err = await failure(
      (async () => {
        for await (const event of llm.streamText(smart)) events.push(event);
      })(),
    );
    expect(err).toMatchObject({ code: 'overloaded' });
    expect(events).toEqual([{ type: 'text-delta', text: 'Hel' }]);
    expect(models()).toEqual([NEON]);
  });

  it('gives the next request to another model after one broke off an answer for being busy', async () => {
    let asked = 0;
    const { llm, models } = setup(() =>
      asked++ === 0 ? failingStream([chunk([{ text: 'Hel' }])], overloaded()) : textReply('Hello'),
    );
    const err = await failure(
      (async () => {
        for await (const _ of llm.streamText(smart)) void _;
      })(),
    );
    expect(err).toMatchObject({ code: 'overloaded' });
    await llm.generateText(smart);
    expect(models()).toEqual([NEON, CARBON]);
  });
});

describe('when every model of the key is busy', () => {
  const HELIUM = 'gemini-helium';
  const HYDROGEN = 'gemini-4-hydrogen';
  const LITE = 'gemini-3.5-flash-lite';
  const fast = { tier: 'fast' as const, prompt: 'x' };
  const overLimit = (seconds: number) =>
    apiError(429, 'You exceeded your current quota.', [
      quotaFailure('10', 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier'),
      retryInfo(`${seconds}s`),
    ]);

  /** Each model is over its limit per minute until the given second; the last one has no quota at all. */
  const limitedUntil = (until: Record<string, number>) => {
    const began = Date.now();
    return ({ model }: { model: string }) => {
      const end = until[model];
      if (end === undefined) return zeroQuota();
      const left = end - (Date.now() - began) / 1000;
      return left > 0 ? overLimit(Math.ceil(left)) : textReply('ok');
    };
  };

  beforeEach(() => vi.useFakeTimers());

  it('waits for the one that is back first', async () => {
    const { llm, models } = setup(limitedUntil({ [HELIUM]: 15, [HYDROGEN]: 20 }));
    const result = llm.generateText(fast);
    await vi.advanceTimersByTimeAsync(14_900);
    expect(models()).toEqual([HELIUM, HYDROGEN, LITE]);
    await vi.advanceTimersByTimeAsync(200);
    await expect(result).resolves.toMatchObject({ text: 'ok', model: HELIUM });
  });

  it('does not wait when that would leave the caller no time for an answer', async () => {
    const { llm, models } = setup(limitedUntil({ [HELIUM]: 15, [HYDROGEN]: 20 }));
    const result = failure(llm.generateText({ ...fast, budgetMs: 18_000 }));
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toMatchObject({ code: 'rate_limited', retryable: true });
    expect(models()).toEqual([HELIUM, HYDROGEN, LITE]);
  });

  it('waits three times at most, however the models answer', async () => {
    const { llm, models } = setup(() => overLimit(1));
    const result = failure(llm.generateText(fast));
    await vi.runAllTimersAsync();
    expect(await result).toMatchObject({ code: 'rate_limited' });
    // two calls to each of the first two and one to the last, then three waits
    expect(models()).toHaveLength(8);
  });

  it('reads the list of the key once one could not serve, whatever the last one does', async () => {
    const { llm, models } = setup(
      ({ model }) => {
        if (model === 'gemini-3.8-flash') return textReply('ok');
        return model === 'gemini-4-hydrogen' ? reply([]) : apiError(503);
      },
      { listed: ['gemini-3.8-flash'] },
    );
    const result = llm.generateText({ tier: 'smart', prompt: 'x' });
    await vi.runAllTimersAsync();
    await expect(result).resolves.toMatchObject({ model: 'gemini-3.8-flash' });
    expect(models().at(-1)).toBe('gemini-3.8-flash');
  });
});

describe('a silent model', () => {
  const NEON = 'gemini-4-neon';
  const CARBON = 'gemini-4-carbon';
  const HELIUM = 'gemini-helium';
  const HYDROGEN = 'gemini-4-hydrogen';
  const smart = { tier: 'smart' as const, thinking: 'low' as const, prompt: 'x' };
  const wait = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);
  const never = () => new Promise<never>(() => {});

  /** One chunk after each of the given pauses in seconds. */
  async function* talks(...pauses: number[]) {
    for (const [index, pause] of pauses.entries()) {
      await new Promise((resolve) => setTimeout(resolve, pause * 1000));
      yield index < pauses.length - 1 ? chunk([{ text: 'and ' }]) : textReply('so on');
    }
  }

  /** Answers of the first model in the order it is asked, silence from then on; the others share one. */
  const models = (first: (() => Outcome)[], others: (model: string) => Outcome) => {
    let asked = 0;
    return setup(({ model }) => (model === NEON ? (first[asked++]?.() ?? 'hang') : others(model)));
  };

  beforeEach(() => vi.useFakeTimers());

  it('asks one more sooner for a caller that will not wait long', async () => {
    const { llm, models: asked } = models([() => 'hang'], () => ok());
    const result = llm.generateText({ ...smart, budgetMs: 16_000 });
    await wait(3.9);
    expect(asked()).toEqual([NEON]);
    await wait(0.2);
    expect(asked()).toEqual([NEON, NEON]);
    await wait(4);
    await expect(result).resolves.toMatchObject({ text: 'ok', model: CARBON });
  });

  it.each<[string, () => Outcome]>([
    ['is not even answered', () => 'hang'],
    [
      'opens a stream and leaves it at that',
      async function* () {
        yield await never();
      },
    ],
    [
      'stops in the middle of an answer nobody has seen yet',
      async function* () {
        yield chunk([{ text: 'Hel' }]);
        yield await never();
      },
    ],
  ])('gets another request when the first %s', async (_name, outcome) => {
    const { llm, models: asked, requests } = models([outcome, ok, ok], ok);
    const result = llm.generateText(smart);
    await wait(9.9);
    expect(asked()).toEqual([NEON]);
    await wait(0.2);
    expect(await result).toMatchObject({ text: 'ok', model: NEON });
    expect(requests.map((request) => request.signal?.aborted)).toEqual([true, false]);
    // which says nothing against it
    await llm.generateText(smart);
    expect(asked()).toEqual([NEON, NEON, NEON]);
  });

  it('gives way to the next one, and is left alone for a minute', async () => {
    let isSilent = true;
    const { llm, models: asked, logs } = setup(({ model }) => (model === NEON && isSilent ? 'hang' : ok()));
    const result = llm.generateText(smart);
    await wait(20.1);
    expect(await result).toMatchObject({ text: 'ok', model: CARBON });
    expect(asked()).toEqual([NEON, NEON, CARBON]);
    expect(logs().filter((line) => line.msg === 'gemini: passing over a busy model')).toMatchObject([
      { model: NEON, reason: 'silent' },
    ]);
    isSilent = false;
    await wait(59);
    expect(await llm.generateText(smart)).toMatchObject({ model: CARBON });
    await wait(2);
    expect(await llm.generateText(smart)).toMatchObject({ model: NEON });
  });

  it('keeps the turn when it was only thinking, and the others are let go', async () => {
    const { llm, models: asked, requests } = setup(() => talks(35));
    const result = llm.generateText(smart);
    await wait(36);
    expect(await result).toMatchObject({ text: 'so on', model: NEON });
    expect(asked()).toEqual([NEON, NEON, CARBON, HELIUM]);
    expect(requests.map((request) => request.signal?.aborted)).toEqual([false, true, true, true]);
    // a request that takes everybody long is held against nobody
    const next = llm.generateText(smart);
    await wait(1);
    expect(asked().slice(4)).toEqual([NEON]);
    await wait(35);
    await next;
  });

  it('keeps the turn when it goes on before anybody else has begun', async () => {
    const { llm, models: asked } = models([() => talks(1, 15)], ok);
    const result = llm.generateText(smart);
    await wait(17);
    expect(await result).toMatchObject({ text: 'and so on', model: NEON });
    expect(asked()).toEqual([NEON, NEON]);
  });

  it('is not one that takes long to say everything', async () => {
    const { llm, models: asked } = setup(() => talks(9, 9, 9, 9, 9, 9));
    const result = llm.generateText(smart);
    await wait(55);
    expect(await result).toMatchObject({ text: 'and and and and and so on', model: NEON });
    expect(asked()).toEqual([NEON]);
  });

  it.each([
    ['none', { thinking: 'off' as const }, 6],
    ['low', {}, 10],
    ['medium', { thinking: 'medium' as const }, 20],
    ['the usual', { thinking: undefined }, 20],
    // whoever asks for a search does not wait much longer than for anything else
    ['low, with a search', { grounding: { googleSearch: true } }, 10],
  ])('gets the time that the effort asks for: %s', async (_name, extra, seconds) => {
    const { llm, models: asked } = setup(() => 'hang');
    const result = failure(llm.generateText({ ...smart, ...extra }));
    await wait(seconds - 0.1);
    expect(asked()).toEqual([NEON]);
    await wait(0.2);
    expect(asked()).toEqual([NEON, NEON]);
    await wait(seconds);
    expect(asked()).toEqual([NEON, NEON, CARBON]);
    await wait(120);
    await result;
  });

  it('may take as long as the whole turn to watch a video', async () => {
    const { llm, models: asked } = setup(() => talks(100));
    const media = [{ fileUri: 'https://www.youtube.com/watch?v=abc' }];
    const result = llm.generateText({ ...smart, media });
    await wait(101);
    expect(await result).toMatchObject({ model: NEON });
    expect(asked()).toEqual([NEON]);
  });

  it('may take as long when all the others are silent too', async () => {
    const { llm, models: asked, requests } = models([() => talks(110)], () => 'hang');
    const result = llm.generateText(smart);
    await wait(109);
    // the first of them is the one that is waited for
    const open = requests.flatMap((request, index) => (request.signal?.aborted ? [] : [index]));
    expect(open).toEqual([0, 6, 7, 8, 9, 10]);
    await wait(2);
    expect(await result).toMatchObject({ model: NEON });
    expect(asked()).toHaveLength(11);
  });

  it('is asked again and again when all the others refuse', async () => {
    const hangs = Array.from({ length: 4 }, () => () => 'hang' as const);
    const { llm, models: asked } = models([...hangs, ok], zeroQuota);
    const result = llm.generateText(smart);
    await wait(50.1);
    expect(await result).toMatchObject({ text: 'ok', model: NEON });
    expect(asked()).toEqual([NEON, NEON, CARBON, HELIUM, HYDROGEN, NEON, NEON, NEON]);
  });

  it('is joined again by one that was busy, but not by one that made nothing of the request', async () => {
    let isBusy = true;
    const { llm, models: asked } = setup(({ model }) => {
      if (model === NEON) return reply([]);
      if (model === CARBON) return isBusy ? apiError(503) : ok();
      return 'hang';
    });
    const result = llm.generateText(smart);
    await wait(55);
    isBusy = false;
    await wait(5.1);
    expect(await result).toMatchObject({ text: 'ok', model: CARBON });
    expect(asked()).toEqual([
      ...[NEON, NEON, CARBON, CARBON],
      ...[HELIUM, HELIUM, HYDROGEN, HYDROGEN, HELIUM, HYDROGEN, CARBON],
    ]);
  });

  it('is not waited for any longer because another one takes a pause', async () => {
    const { llm, models: asked } = models([], (model) =>
      model === CARBON ? apiError(429, 'x', [retryInfo('9s')]) : ok(),
    );
    const result = llm.generateText(smart);
    await wait(30.1);
    expect(await result).toMatchObject({ model: HELIUM });
    expect(asked()).toEqual([NEON, NEON, CARBON, CARBON, HELIUM]);
  });

  it.each<[string, () => Outcome]>([
    // the fifth request, after 24 s, finds that all three have been asked before
    ['have been asked', () => 'hang'],
    ['have refused', zeroQuota],
  ])('is not held up by a slow list of models when all the others %s', async (_name, others) => {
    const answers = [24.5];
    const fake = createFakeGemini(({ model }) => {
      const seconds = model === HELIUM ? answers.shift() : undefined;
      return seconds ? talks(seconds) : model === HELIUM ? 'hang' : others();
    });
    const list = vi.spyOn(fake.client.models, 'list').mockImplementation(never);
    const llm = createGeminiProvider(testContext().ctx, { client: fake.client }) as LlmProvider;
    const result = llm.generateText({ tier: 'fast', thinking: 'off', prompt: 'x' });
    await wait(24.6);
    expect(list).toHaveBeenCalledOnce();
    expect(await result).toMatchObject({ text: 'so on', model: HELIUM });
  });

  it('is joined by further models of the list when all of the tier are silent', async () => {
    const { llm, models: asked } = setup(({ model }) => (model === 'gemini-3.8-flash' ? ok() : 'hang'), {
      listed: ['gemini-3.8-flash'],
    });
    const result = llm.generateText({ tier: 'fast', thinking: 'off', prompt: 'x' });
    await wait(30.1);
    expect(await result).toMatchObject({ text: 'ok', model: 'gemini-3.8-flash' });
    const LITE = 'gemini-3.5-flash-lite';
    expect(asked()).toEqual([HELIUM, HELIUM, HYDROGEN, LITE, HYDROGEN, 'gemini-3.8-flash']);
  });

  it('is not blamed when it had no more than a moment', async () => {
    let isFirst = true;
    const { llm, models: asked } = setup(async ({ model }) => {
      if (model === NEON) return 'hang';
      if (model === HYDROGEN) return ok();
      if (model === HELIUM) return isFirst ? 'hang' : ok();
      await new Promise((resolve) => setTimeout(resolve, 10_500));
      return apiError(429, 'x', [quotaFailure('250', 'GenerateRequestsPerDayPerProjectPerModel')]);
    });
    const result = llm.generateText(smart);
    // the third model says no half a second after the fourth was asked, and the last one takes the request
    await wait(30.6);
    expect(await result).toMatchObject({ model: HYDROGEN });
    isFirst = false;
    expect(await llm.generateText(smart)).toMatchObject({ model: HELIUM });
    expect(asked()).toEqual([NEON, NEON, CARBON, HELIUM, HYDROGEN, HELIUM]);
  });

  it('is replaced at once by the one after next when the next one is busy', async () => {
    const { llm, models: asked } = models([], (model) => (model === CARBON ? apiError(503) : ok()));
    const result = llm.generateText(smart);
    await wait(20.1);
    expect(await result).toMatchObject({ model: HELIUM });
    expect(asked()).toEqual([NEON, NEON, CARBON, CARBON, HELIUM]);
  });

  it.each<[string, () => Outcome, number]>([
    ['has nothing to say', () => reply([]), 2],
    ['stops half-way', () => [chunk([])], 3],
    ['refuses the request', () => apiError(400), 1],
    ['refuses the topic', () => textReply('no', { finishReason: FinishReason.SAFETY }), 1],
  ])('is still heard when the next one %s', async (_name, outcome, attempts) => {
    const { llm, models: asked } = models([() => talks(28)], (model) =>
      model === CARBON ? outcome() : 'hang',
    );
    const result = llm.generateText(smart);
    await wait(29);
    expect(await result).toMatchObject({ text: 'so on', model: NEON });
    expect(asked()).toEqual([NEON, NEON, ...Array.from({ length: attempts }, () => CARBON), HELIUM]);
  });

  it.each<[string, () => Outcome, LlmErrorCode]>([
    ['the key is refused', () => apiError(401), 'upstream'],
    ['the network is down', () => new TypeError('fetch failed'), 'upstream'],
    [
      'a search is not to be had',
      () => apiError(400, 'Google Search is not supported.'),
      'grounding_unavailable',
    ],
  ])('is not waited for when %s', async (_name, outcome, code) => {
    const { llm } = models([], outcome);
    const result = failure(llm.generateText({ ...smart, grounding: { googleSearch: true } }));
    await wait(25);
    expect(await result).toMatchObject({ code });
  });

  it('has five others beside it at most, a dozen all in all, and no longer than the turn', async () => {
    const { llm, models: asked, requests, logs } = setup(() => 'hang');
    const result = failure(llm.generateText(smart));
    const open = () => requests.filter((request) => !request.signal?.aborted);
    for (let second = 0; second < 119; second++) {
      await wait(1);
      expect(open().length).toBeLessThanOrEqual(6);
    }
    expect(asked()).toEqual([
      ...[NEON, NEON, CARBON, HELIUM, HYDROGEN],
      ...[CARBON, HELIUM, HYDROGEN, NEON, CARBON, HELIUM, HYDROGEN],
    ]);
    await wait(1);
    expect(await result).toMatchObject({ code: 'timeout', retryable: true });
    expect(open()).toEqual([]);
    expect(logs().find((line) => line.msg === 'llm call')).toMatchObject({
      outcome: 'timeout',
      asked: { [NEON]: 3, [CARBON]: 3, [HELIUM]: 3, [HYDROGEN]: 3 },
    });
    // nobody took the request, so it is held against nobody
    const next = failure(llm.generateText(smart));
    await wait(1);
    expect(asked().at(-1)).toBe(NEON);
    await wait(120);
    await next;
  });

  it('costs a dozen requests at most, and one that fails then is not made again', async () => {
    let made = 0;
    const { llm, models: asked } = setup(() => (++made < 12 ? 'hang' : apiError(503)));
    const result = failure(llm.generateText({ ...smart, thinking: 'off' }));
    await wait(119);
    expect(asked()).toHaveLength(12);
    await wait(1);
    expect(await result).toMatchObject({ code: 'timeout' });
  });

  it('keeps an answer that is already being read', async () => {
    const { llm, models: asked } = setup(() => talks(1, 50));
    const events: LlmStreamEvent[] = [];
    const reading = (async () => {
      for await (const event of llm.streamText(smart)) events.push(event);
    })();
    await wait(52);
    await reading;
    expect(events.map((event) => event.type)).toEqual(['text-delta', 'text-delta', 'finish']);
    expect(asked()).toEqual([NEON]);
  });
});

describe('timeouts', () => {
  /** Says a word every so many seconds, for so many words. */
  async function* talks(seconds: number, words = Infinity) {
    for (let word = 1; word <= words; word++) {
      await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
      yield word < words ? chunk([{ text: 'and ' }]) : textReply('so on');
    }
  }

  it.each([
    ['fast' as const, 60_000],
    ['smart' as const, 120_000],
  ])('gives the %s tier %i ms to answer', async (tier, limit) => {
    vi.useFakeTimers();
    const { llm, requests } = setup(() => 'hang');
    const result = failure(llm.generateText({ tier, prompt: 'x' }));
    await vi.advanceTimersByTimeAsync(limit - 1);
    expect(requests[0]!.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatchObject({ code: 'timeout', retryable: true });
    expect(requests.every((request) => request.signal?.aborted)).toBe(true);
  });

  it('lets an answer finish that is still coming in by then', async () => {
    vi.useFakeTimers();
    const { llm, requests } = setup(() => talks(7, 12));
    const result = llm.generateText(ask);
    await vi.advanceTimersByTimeAsync(84_000);
    expect(await result).toMatchObject({ text: `${'and '.repeat(11)}so on` });
    expect(requests).toHaveLength(1);
  });

  it('but not one without end', async () => {
    vi.useFakeTimers();
    const { llm, requests } = setup(() => talks(7));
    const result = failure(llm.generateText(ask));
    await vi.advanceTimersByTimeAsync(89_999);
    expect(requests[0]!.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatchObject({ code: 'timeout', retryable: true });
    expect(requests).toHaveLength(1);
  });

  it('covers an answer that stops while it is being read', async () => {
    vi.useFakeTimers();
    async function* stalls() {
      yield chunk([{ text: 'Hel' }]);
      await new Promise(() => {});
    }
    const { llm, requests } = setup(() => stalls());
    const events: LlmStreamEvent[] = [];
    const result = failure(
      (async () => {
        for await (const event of llm.streamText(ask)) events.push(event);
      })(),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await result).toMatchObject({ code: 'timeout' });
    expect(events).toEqual([{ type: 'text-delta', text: 'Hel' }]);
    expect(requests).toHaveLength(1);
  });
});

describe('cancellation', () => {
  it('does not call the API for a request that is already aborted', async () => {
    const { llm, requests } = setup(ok);
    const signal = AbortSignal.abort();
    expect(await failure(llm.generateText({ ...ask, signal }))).toMatchObject({ code: 'aborted' });
    expect(requests).toHaveLength(0);
  });

  it('gives up on a hanging call as soon as the caller aborts', async () => {
    const controller = new AbortController();
    const { llm, requests } = setup(() => {
      queueMicrotask(() => controller.abort());
      return 'hang';
    });
    const err = await failure(llm.generateText({ ...ask, signal: controller.signal }));
    expect(err).toMatchObject({ code: 'aborted', retryable: false });
    expect(requests[0]!.signal?.aborted).toBe(true);
  });

  it('stops waiting for a retry when the caller aborts', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const { llm, requests } = setup(() => apiError(429, 'x', [retryInfo('9s')]));
    const result = failure(llm.generateText({ ...ask, signal: controller.signal }));
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    expect(await result).toMatchObject({ code: 'aborted' });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(requests).toHaveLength(1);
  });

  it('ends a stream that is aborted between chunks', async () => {
    const controller = new AbortController();
    let closed = false;
    async function* endless() {
      try {
        for (;;) {
          await Promise.resolve();
          yield chunk([{ text: 'a' }]);
        }
      } finally {
        closed = true;
      }
    }
    const { llm, logs } = setup(() => endless());
    let count = 0;
    const err = await failure(
      (async () => {
        for await (const event of llm.streamText({ ...ask, signal: controller.signal })) {
          if (event.type === 'text-delta' && ++count === 3) controller.abort();
        }
      })(),
    );
    expect(err.code).toBe('aborted');
    expect(count).toBe(3);
    await vi.waitFor(() => expect(closed).toBe(true));
    expect(logs().filter((line) => line.msg === 'llm call')).toMatchObject([
      { level: 'info', outcome: 'aborted' },
    ]);
  });

  it('releases the connection and logs when the consumer stops reading', async () => {
    const { llm, requests, logs } = setup(() => [chunk([{ text: 'a' }]), textReply('b')]);
    for await (const event of llm.streamText(ask)) {
      if (event.type === 'text-delta') break;
    }
    expect(requests[0]!.signal?.aborted).toBe(true);
    expect(logs().filter((line) => line.msg === 'llm call')).toMatchObject([{ outcome: 'cancelled' }]);
  });
});
