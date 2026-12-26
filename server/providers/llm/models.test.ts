import { ThinkingLevel } from '@google/genai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { LlmTier } from '../../types.ts';
import {
  apiError,
  errorInfo,
  notFound,
  reply,
  script,
  setup,
  textReply,
  zeroQuota,
} from './__fixtures__/fakeGemini.ts';
import { createGeminiProvider } from './gemini.ts';
import {
  acceptsTemperature,
  apiVersionFor,
  rankModels,
  supportsStructuredGrounding,
  thinkingLevelFor,
  type Effort,
} from './models.ts';

const { MINIMAL, LOW, MEDIUM, HIGH } = ThinkingLevel;
const ok = () => textReply('ok');
const ask = (tier: LlmTier) => ({ tier, prompt: 'hi' });

afterEach(() => vi.useRealTimers());

describe('model capabilities', () => {
  it.each<[string, Effort | undefined, ThinkingLevel | undefined]>([
    ['gemini-4-neon', 'off', LOW],
    ['gemini-4-neon', 'high', HIGH],
    ['gemini-4-carbon', 'off', LOW],
    ['gemini-4-carbon', 'medium', MEDIUM],
    ['gemini-4-hydrogen', 'off', LOW],
    ['gemini-helium', 'off', MINIMAL],
    ['gemini-helium', 'low', LOW],
    ['gemini-3.5-flash-lite', 'off', MINIMAL],
    ['gemini-3.5-flash-lite-001', 'high', HIGH],
    ['gemini-2.0-flash', 'high', undefined],
    ['gemini-9-unheard-of', 'medium', undefined],
  ])('thinking for %s at %s', (model, effort, level) => {
    expect(thinkingLevelFor(model, 'smart', effort)).toBe(level);
  });

  it('thinks moderately on the smart tier and lightly on the fast tier by default', () => {
    expect(thinkingLevelFor('gemini-helium', 'smart')).toBe(MEDIUM);
    expect(thinkingLevelFor('gemini-helium', 'fast')).toBe(LOW);
  });

  it.each([
    ['gemini-2.0-flash', true],
    ['gemini-3-flash-preview', true],
    ['gemini-3.5-flash-lite', true],
    ['gemini-3.6-flash', false],
    ['gemini-3.8-flash', false],
    ['gemini-4-neon', false],
    ['gemini-helium', false],
    ['my-model', false],
  ])('sends temperature to %s: %s', (model, accepted) => {
    expect(acceptsTemperature(model)).toBe(accepted);
  });

  it('allows structured grounding on Gemini 3 and later only', () => {
    expect(supportsStructuredGrounding('gemini-4-neon')).toBe(true);
    expect(supportsStructuredGrounding('gemini-helium')).toBe(true);
    expect(supportsStructuredGrounding('gemini-2.0-flash')).toBe(false);
  });

  it('uses v1 unless something needs v1beta', () => {
    expect(apiVersionFor('gemini-4-neon', false)).toBe('v1');
    expect(apiVersionFor('gemini-4-neon', true)).toBe('v1beta');
    expect(apiVersionFor('gemini-5-flash-preview', false)).toBe('v1beta');
  });

  it('ranks listed models by family and drops unsuitable or retired ones', () => {
    const listed = [
      'gemini-2.5-flash',
      'gemini-3.5-flash-lite',
      'gemini-3.5-flash',
      'gemini-3.8-flash',
      'gemini-4-argon',
      'gemini-4-carbon',
      'gemini-4-hydrogen',
      'gemini-helium',
      'gemini-flash-latest',
      'gemini-3.8-flash-image',
      'gemini-3.1-flash-tts-preview',
      'gemini-embedding-001',
      'gemma-4',
    ];
    expect(rankModels(listed, 'smart')).toEqual([
      'gemini-4-carbon',
      'gemini-4-hydrogen',
      'gemini-helium',
      'gemini-3.8-flash',
      'gemini-3.5-flash-lite',
    ]);
    expect(rankModels(listed, 'fast').slice(0, 3)).toEqual([
      'gemini-helium',
      'gemini-4-hydrogen',
      'gemini-3.8-flash',
    ]);
  });
});

describe('tier resolution and fallback', () => {
  it('is null without a key', () => {
    const { ctx } = setup(ok, { env: { geminiApiKey: undefined } });
    expect(createGeminiProvider(ctx)).toBeNull();
  });

  it.each<[LlmTier, string]>([
    ['smart', 'gemini-4-neon'],
    ['fast', 'gemini-helium'],
  ])('starts the %s tier with %s', async (tier, model) => {
    const { llm, models } = setup(ok);
    const result = await llm.generateText(ask(tier));
    expect(models()).toEqual([model]);
    expect(result.model).toBe(model);
  });

  it('puts a configured model first and keeps the defaults behind it', async () => {
    const { llm, models } = setup(script(notFound('mine'), ok), { env: { geminiModelSmart: 'models/mine' } });
    await llm.generateText(ask('smart'));
    expect(models()).toEqual(['mine', 'gemini-4-neon']);
  });

  it.each([
    ['not found', () => notFound('gemini-4-neon')],
    ['permission denied', () => apiError(403, 'Permission denied on this model.')],
    ['zero quota', zeroQuota],
  ])('moves to the next model on "%s", remembers it and warns once', async (_name, failure) => {
    const { llm, models, logs } = setup(script(failure(), ok, ok, ok));
    expect((await llm.generateText(ask('smart'))).model).toBe('gemini-4-carbon');
    await llm.generateText(ask('smart'));
    await llm.generateText(ask('smart'));
    expect(models()).toEqual(['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-carbon', 'gemini-4-carbon']);
    const warnings = logs().filter((line) => line.msg === 'gemini: using a fallback model');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      level: 'warn',
      model: 'gemini-4-carbon',
      preferred: 'gemini-4-neon',
    });
    expect(await llm.describe()).toMatchObject({ smart: 'gemini-4-carbon' });
  });

  it('does not fall back when the key itself is refused', async () => {
    const { llm, requests } = setup(
      script(apiError(403, 'Key blocked.', [errorInfo('API_KEY_SERVICE_BLOCKED')])),
    );
    await expect(llm.generateText(ask('smart'))).rejects.toMatchObject({
      code: 'upstream',
      retryable: false,
    });
    expect(requests).toHaveLength(1);
  });

  it('asks the model list when the whole chain is gone', async () => {
    const { llm, models, listCalls } = setup(
      (request) => (request.model === 'gemini-5-flash' ? textReply('ok') : notFound(request.model)),
      { listed: ['gemini-2.5-flash', 'gemini-5-flash', 'gemini-flash-latest'] },
    );
    const result = await llm.generateText(ask('fast'));
    expect(result.model).toBe('gemini-5-flash');
    expect(models()).toEqual([
      'gemini-helium',
      'gemini-4-hydrogen',
      'gemini-3.5-flash-lite',
      'gemini-5-flash',
    ]);
    expect(listCalls()).toBe(1);
  });

  it('fails cleanly when there is no usable model at all', async () => {
    const { llm, requests } = setup((request) => notFound(request.model), { listed: new Error('down') });
    await expect(llm.generateText(ask('fast'))).rejects.toMatchObject({
      code: 'upstream',
      message: 'No AI model is available to this site. The site owner needs to check its setup.',
      retryable: false,
    });
    expect(requests).toHaveLength(3);
  });

  it('reports a quota that covers no model as a rate limit', async () => {
    const { llm } = setup(() => zeroQuota());
    await expect(llm.generateText(ask('fast'))).rejects.toMatchObject({
      code: 'rate_limited',
      retryable: false,
    });
  });

  it('tries a refused model again after an hour', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
    const { llm, models } = setup(script(notFound('gemini-4-neon'), ok, ok, ok));
    await llm.generateText(ask('smart'));
    vi.setSystemTime(new Date('2027-01-01T01:01:00Z'));
    await llm.generateText(ask('smart'));
    // the model that answered stays first until it is refused itself
    expect(models()).toEqual(['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-carbon']);
  });

  it('does not blame a model for refusing something only this request asked for', async () => {
    const { llm, models } = setup(script(apiError(403, 'No access.'), ok, ok, ok, ok));
    const grounded = { ...ask('smart'), grounding: { googleSearch: true } };
    // another model takes the grounded request, so the first one is skipped for grounded ones only
    await llm.generateText(grounded);
    await llm.generateText(grounded);
    await llm.generateText(ask('smart'));
    expect(models()).toEqual(['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-carbon', 'gemini-4-neon']);
  });
});

describe('describe', () => {
  it('names the preferred models when they are listed', async () => {
    const { llm, requests } = setup(ok, { listed: ['gemini-4-neon', 'gemini-helium'] });
    expect(await llm.describe()).toEqual({ smart: 'gemini-4-neon', fast: 'gemini-helium' });
    expect(requests).toHaveLength(0);
  });

  it('names the first listed fallback for a key without the preferred model', async () => {
    const { llm, listCalls } = setup(ok, { listed: ['gemini-helium', 'gemini-4-hydrogen'] });
    expect(await llm.describe()).toEqual({ smart: 'gemini-helium', fast: 'gemini-helium' });
    await llm.describe();
    expect(listCalls()).toBe(1);
  });

  it('answers without a model list, and prefers configured names', async () => {
    const down = setup(ok, { listed: new Error('down') });
    expect(await down.llm.describe()).toEqual({ smart: 'gemini-4-neon', fast: 'gemini-helium' });
    const pinned = setup(ok, { env: { geminiModelSmart: 'a', geminiModelFast: 'b' } });
    expect(await pinned.llm.describe()).toEqual({ smart: 'a', fast: 'b' });
    expect(pinned.listCalls()).toBe(0);
  });
});

it('has a reply corrected by the model that wrote it, or by the next one when that is gone', async () => {
  const wrong = () => reply([{ text: '{}', thoughtSignature: 'sig' }]);
  const right = () => textReply('{"a":"b"}');
  const request = { ...ask('smart'), schema: z.object({ a: z.string() }) };

  const same = setup(script(wrong(), right()));
  await same.llm.generateObject(request);
  expect(same.models()).toEqual(['gemini-4-neon', 'gemini-4-neon']);
  expect(same.requests[1]!.contents[1]!.parts).toEqual([{ text: '{}', thoughtSignature: 'sig' }]);

  const gone = setup(script(wrong(), notFound('gemini-4-neon'), right()));
  expect(await gone.llm.generateObject(request)).toMatchObject({ object: { a: 'b' } });
  expect(gone.models()).toEqual(['gemini-4-neon', 'gemini-4-neon', 'gemini-4-carbon']);
  // the signature means something to its author only
  expect(gone.requests[2]!.contents[1]!.parts).toEqual([{ text: '{}' }]);
});
