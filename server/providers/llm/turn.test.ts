/** Error mapping, retries, timeouts and cancellation. */
import { BlockedReason, FinishReason, type ApiError, type GenerateContentResponse } from '@google/genai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LlmError, type LlmErrorCode, type LlmStreamEvent } from '../../types.ts';
import {
  apiError,
  chunk,
  collect,
  errorInfo,
  failingStream,
  quotaFailure,
  reply,
  retryInfo,
  script,
  setup,
  streamApiError,
  textReply,
  type Outcome,
} from './__fixtures__/fakeGemini.ts';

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

  it.each<[string, () => Outcome, LlmErrorCode, boolean, number]>([
    ['429', () => apiError(429, upstreamBody), 'rate_limited', true, 3],
    [
      '429 with a long retry delay',
      () => apiError(429, upstreamBody, [retryInfo('47s')]),
      'rate_limited',
      true,
      1,
    ],
    [
      '429 daily quota',
      () => apiError(429, upstreamBody, [quotaFailure('200', 'GenerateRequestsPerDayPerProjectPerModel')]),
      'rate_limited',
      false,
      1,
    ],
    ['503', () => apiError(503, 'The model is overloaded.'), 'overloaded', true, 3],
    ['500', () => apiError(500, upstreamBody), 'upstream', true, 3],
    ['504', () => apiError(504, upstreamBody), 'timeout', true, 3],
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
    ['a blocked prompt', blocked, 'safety_blocked', false, 1],
    ['SAFETY', finished(FinishReason.SAFETY), 'safety_blocked', false, 1],
    ['PROHIBITED_CONTENT', finished(FinishReason.PROHIBITED_CONTENT), 'safety_blocked', false, 1],
    ['BLOCKLIST', finished(FinishReason.BLOCKLIST), 'safety_blocked', false, 1],
    ['SPII', finished(FinishReason.SPII), 'safety_blocked', false, 1],
    // odd replies and empty ones get exactly one more attempt
    ['RECITATION', finished(FinishReason.RECITATION), 'upstream', true, 2],
    ['an empty candidate', () => reply([]), 'upstream', true, 2],
    ['no candidate at all', () => Object.assign(textReply('x'), { candidates: [] }), 'upstream', true, 2],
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
    ['a long retry delay', streamApiError(429, 'x', [retryInfo('47s')]), 'rate_limited', true, 1],
    [
      'a daily quota',
      streamApiError(429, 'x', [quotaFailure('50', 'GenerateRequestsPerDayPerProject')]),
      'rate_limited',
      false,
      1,
    ],
    ['a refused key', streamApiError(400, 'x', [errorInfo('API_KEY_INVALID')]), 'upstream', false, 1],
    ['overload', streamApiError(503, 'The model is overloaded.'), 'overloaded', true, 3],
  ])('reads %s from a streaming call too', async (_name, error, code, retryable, attempts) => {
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
      outcome: 'ok',
      steps: 1,
      retries: 1,
      inputTokens: 7,
      outputTokens: 2,
      totalTokens: 9,
    });
    expect(calls[0]!.ms).toBeTypeOf('number');
    expect(lines.join()).not.toMatch(/private|secret plan/);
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

describe('timeouts', () => {
  it.each([
    ['fast' as const, 60_000],
    ['smart' as const, 120_000],
  ])('gives the %s tier %i ms', async (tier, limit) => {
    vi.useFakeTimers();
    const { llm, requests } = setup(() => 'hang');
    const result = failure(llm.generateText({ tier, prompt: 'x' }));
    await vi.advanceTimersByTimeAsync(limit - 1);
    expect(requests[0]!.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatchObject({ code: 'timeout', retryable: true });
    expect(requests[0]!.signal?.aborted).toBe(true);
    expect(requests).toHaveLength(1);
  });

  it('covers a stream that stalls halfway', async () => {
    vi.useFakeTimers();
    async function* stalls() {
      yield chunk([{ text: 'Hel' }]);
      await new Promise(() => {});
    }
    const { llm } = setup(() => stalls());
    const events: LlmStreamEvent[] = [];
    const result = failure(
      (async () => {
        for await (const event of llm.streamText(ask)) events.push(event);
      })(),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await result).toMatchObject({ code: 'timeout' });
    expect(events).toEqual([{ type: 'text-delta', text: 'Hel' }]);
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
