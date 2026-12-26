import { ThinkingLevel } from '@google/genai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LlmBaseRequest } from '../../types.ts';
import {
  apiError,
  quotaFailure,
  retryInfo,
  script,
  setup,
  textReply,
  zeroQuota,
} from './__fixtures__/fakeGemini.ts';

const ok = () => textReply('ok');
const video = { fileUri: 'https://www.youtube.com/watch?v=abc123' };
const photo = { mimeType: 'image/jpeg', dataBase64: 'aGVsbG8=' };
const photoPart = { inlineData: { mimeType: 'image/jpeg', data: 'aGVsbG8=' } };

afterEach(() => vi.useRealTimers());

async function sent(request: Partial<LlmBaseRequest>, env = {}) {
  const fake = setup(ok, { env });
  await fake.llm.generateText({ tier: 'fast', prompt: 'hi', ...request });
  return fake.requests[0]!;
}

describe('request building', () => {
  it('sends a plain prompt with nothing the caller did not ask for', async () => {
    const request = await sent({});
    expect(request.contents).toEqual([{ role: 'user', parts: [{ text: 'hi' }] }]);
    // the fast tier's default effort is the only setting; no output cap, no temperature, stable API
    expect(request.config).toEqual({ thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } });
    expect(request.signal).toBeInstanceOf(AbortSignal);
  });

  it('puts the system prompt, images and media where the API expects them', async () => {
    const request = await sent({
      system: 'Be brief.',
      prompt: 'What is this?',
      images: [photo],
      media: [video, { fileUri: 'files/abc', mimeType: 'video/mp4', seconds: 600 }],
      maxOutputTokens: 4000,
    });
    expect(request.config.systemInstruction).toBe('Be brief.');
    expect(request.config.maxOutputTokens).toBe(4000);
    expect(request.contents).toEqual([
      {
        role: 'user',
        parts: [
          photoPart,
          { fileData: { fileUri: video.fileUri } },
          { fileData: { fileUri: 'files/abc', mimeType: 'video/mp4' }, videoMetadata: { endOffset: '600s' } },
          { text: 'What is this?' },
        ],
      },
    ]);
  });

  it('maps a conversation, merging turns of one role and dropping empty ones', async () => {
    const request = await sent({
      prompt: 'ignored when messages are given',
      messages: [
        { role: 'user', text: 'one', images: [photo] },
        { role: 'model', text: '' },
        { role: 'user', text: 'two' },
        { role: 'model', text: 'three' },
        { role: 'user', text: 'four' },
      ],
      media: [video],
    });
    expect(request.contents).toEqual([
      { role: 'user', parts: [photoPart, { text: 'one' }, { text: 'two' }] },
      { role: 'model', parts: [{ text: 'three' }] },
      { role: 'user', parts: [{ fileData: { fileUri: video.fileUri } }, { text: 'four' }] },
    ]);
  });

  it.each<Partial<LlmBaseRequest>>([
    { prompt: '' },
    { prompt: undefined },
    { messages: [] },
    { messages: [{ role: 'model', text: 'hello' }] },
  ])('refuses a request without a user turn: %o', async (request) => {
    const { llm, requests } = setup(ok);
    await expect(llm.generateText({ tier: 'fast', ...request })).rejects.toMatchObject({
      code: 'unsupported',
    });
    expect(requests).toHaveLength(0);
  });

  it.each<[string, LlmBaseRequest['thinking'], ThinkingLevel]>([
    ['gemini-4-carbon', 'off', ThinkingLevel.LOW],
    ['gemini-helium', 'off', ThinkingLevel.MINIMAL],
    ['gemini-helium', 'high', ThinkingLevel.HIGH],
  ])('tells %s how hard to think (%s)', async (model, thinking, level) => {
    const request = await sent({ thinking }, { geminiModelFast: model });
    expect(request.config.thinkingConfig).toEqual({ thinkingLevel: level });
  });

  it('sends temperature only to a model that takes it, and no thinking level it does not know', async () => {
    const modern = await sent({ temperature: 0.2 });
    expect(modern.config).not.toHaveProperty('temperature');
    const older = await sent({ temperature: 0.2 }, { geminiModelFast: 'gemini-2.0-flash' });
    expect(older.config).toEqual({ temperature: 0.2 });
  });

  it('uses v1beta only for preview models and for video links, which are a preview', async () => {
    const preview = await sent({}, { geminiModelFast: 'gemini-5-flash-preview' });
    expect(preview.config.httpOptions).toEqual({ apiVersion: 'v1beta' });
    expect((await sent({ media: [video] })).config.httpOptions).toEqual({ apiVersion: 'v1beta' });
    expect((await sent({ images: [photo] })).config).not.toHaveProperty('httpOptions');
  });

  it('refuses remote media on a model that cannot read it', async () => {
    const { llm, requests } = setup(ok, { env: { geminiModelFast: 'gemma-4' } });
    await expect(llm.generateText({ tier: 'fast', prompt: 'x', media: [video] })).rejects.toMatchObject({
      code: 'unsupported',
    });
    expect(requests).toHaveLength(0);
  });

  it('reports media the API cannot process as unsupported', async () => {
    const { llm } = setup(() => apiError(400, 'Cannot fetch content from the provided file_uri.'));
    await expect(llm.generateText({ tier: 'fast', prompt: 'x', media: [video] })).rejects.toMatchObject({
      code: 'unsupported',
    });
  });
});

describe('grounding requests', () => {
  it('declares the grounding tools, with the language of the results if there is one', async () => {
    const both = await sent({ grounding: { googleSearch: true, urlContext: true, languageCode: 'it' } });
    expect(both.config.tools).toEqual([{ googleSearch: {} }, { urlContext: {} }]);
    expect(both.config.toolConfig).toEqual({ retrievalConfig: { languageCode: 'it' } });

    const page = await sent({ grounding: { urlContext: true } });
    expect(page.config.tools).toEqual([{ urlContext: {} }]);
    expect(page.config).not.toHaveProperty('toolConfig');
  });

  it('refuses a search without calling the API when it is switched off', async () => {
    const { llm, requests } = setup(ok, { env: { geminiSearchGrounding: false } });
    const grounding = { googleSearch: true };
    await expect(llm.generateText({ tier: 'fast', prompt: 'x', grounding })).rejects.toMatchObject({
      code: 'grounding_unavailable',
    });
    expect(requests).toHaveLength(0);
  });

  it.each([
    ['the request is rejected', () => apiError(400, 'Google Search Grounding is not supported.')],
    ['the tool is not supported', () => apiError(400, "Tool 'googleSearch' is not supported by this model.")],
  ])('fails fast for ten minutes after %s', async (_name, failure) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
    const { llm, requests, logs } = setup(script(failure(), ok, ok));
    const grounded = { tier: 'fast' as const, prompt: 'x', grounding: { googleSearch: true } };

    await expect(llm.generateText(grounded)).rejects.toMatchObject({
      code: 'grounding_unavailable',
      retryable: false,
    });
    await expect(llm.generateText(grounded)).rejects.toMatchObject({ code: 'grounding_unavailable' });
    expect(requests).toHaveLength(1);
    expect(logs().filter((line) => line.msg === 'gemini: grounding is not available')).toHaveLength(1);
    // other requests are not affected
    await llm.generateText({ tier: 'fast', prompt: 'x' });

    vi.setSystemTime(new Date('2027-01-01T00:11:00Z'));
    await llm.generateText(grounded);
    expect(requests).toHaveLength(3);
  });

  it('reports grounding as unavailable when no model accepts it on this key', async () => {
    const { llm, requests } = setup(() => zeroQuota());
    const grounded = { tier: 'fast' as const, prompt: 'x', grounding: { googleSearch: true } };
    await expect(llm.generateText(grounded)).rejects.toMatchObject({ code: 'grounding_unavailable' });
    const calls = requests.length;
    await expect(llm.generateText(grounded)).rejects.toMatchObject({ code: 'grounding_unavailable' });
    expect(requests).toHaveLength(calls);
  });

  // what a key without billing gets for a search: a used-up quota, but neither which one nor for how long
  const noSearchQuota = (message = 'You exceeded your current quota, please check your plan and billing.') =>
    apiError(429, message);
  const search = { tier: 'fast' as const, prompt: 'x', grounding: { googleSearch: true } };

  it('asks a model that works once, then knows that this key cannot search', async () => {
    const { llm, requests } = setup(({ config }) => (config.tools ? noSearchQuota() : ok()));
    await llm.generateText({ tier: 'fast', prompt: 'x' });
    for (let i = 0; i < 3; i++) {
      await expect(llm.generateText(search)).rejects.toMatchObject({ code: 'grounding_unavailable' });
    }
    expect(requests).toHaveLength(2);
    // the model itself is not held responsible
    expect(await llm.generateText({ tier: 'fast', prompt: 'x' })).toMatchObject({ model: 'gemini-helium' });
  });

  it('asks each model once when none has answered yet', async () => {
    const { llm, models } = setup(() => noSearchQuota('Resource has been exhausted (e.g. check quota).'));
    await expect(llm.generateText(search)).rejects.toMatchObject({ code: 'grounding_unavailable' });
    await expect(llm.generateText(search)).rejects.toMatchObject({ code: 'grounding_unavailable' });
    expect(models()).toEqual(['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite']);
  });

  it('believes a refusal that says it is about the search', async () => {
    const { llm, requests } = setup(() =>
      noSearchQuota('Grounding with Google Search requires an active paid billing tier.'),
    );
    await expect(llm.generateText(search)).rejects.toMatchObject({ code: 'grounding_unavailable' });
    expect(requests).toHaveLength(1);
  });

  it('does not take a limit that will pass for a missing search', async () => {
    const perMinute = quotaFailure('10', 'GenerateRequestsPerMinutePerProjectPerModel');
    // longer than the turn, so that nothing is waited for
    const { llm } = setup(({ config }) =>
      config.tools ? apiError(429, 'You exceeded your current quota.', [perMinute, retryInfo('90s')]) : ok(),
    );
    await llm.generateText({ tier: 'fast', prompt: 'x' });
    await expect(llm.generateText(search)).rejects.toMatchObject({ code: 'rate_limited', retryable: true });
    await expect(llm.generateText(search)).rejects.toMatchObject({ code: 'rate_limited', retryable: true });
  });

  it('has another model search when only the daily quota of the first is used up', async () => {
    const usedUp = quotaFailure('250', 'GenerateRequestsPerDayPerProjectPerModel');
    const { llm, models } = setup(({ model, config }) =>
      config.tools && model === 'gemini-helium' ? apiError(429, 'Quota exceeded.', [usedUp]) : ok(),
    );
    await llm.generateText({ tier: 'fast', prompt: 'x' });
    for (let i = 0; i < 2; i++) {
      expect(await llm.generateText(search)).toMatchObject({ text: 'ok', model: 'gemini-4-hydrogen' });
    }
    expect(models()).toEqual(['gemini-helium', 'gemini-helium', 'gemini-4-hydrogen', 'gemini-4-hydrogen']);
  });

  it('takes a used-up quota of the search for what it is, even if each model has its own', async () => {
    const usedUp = quotaFailure('500', 'SearchGroundingRequestsPerDayPerProjectPerModel');
    const { llm, requests } = setup(() => apiError(429, 'Quota exceeded.', [usedUp]));
    await expect(llm.generateText(search)).rejects.toMatchObject({ code: 'grounding_unavailable' });
    expect(requests).toHaveLength(1);
  });

  it('knows an unexplained limit for one that will pass once a search has worked', async () => {
    const outcomes = [ok, noSearchQuota, noSearchQuota, ok];
    const { llm, models } = setup(() => outcomes.shift()!());
    await llm.generateText(search);
    expect(await llm.generateText(search)).toMatchObject({ text: 'ok', model: 'gemini-4-hydrogen' });
    expect(models()).toEqual(['gemini-helium', 'gemini-helium', 'gemini-helium', 'gemini-4-hydrogen']);
  });

  it('keeps an unexplained limit on opening a page for what it is', async () => {
    const { llm } = setup(() => noSearchQuota());
    await expect(
      llm.generateText({ tier: 'fast', prompt: 'x', grounding: { urlContext: true } }),
    ).rejects.toMatchObject({ code: 'rate_limited', retryable: true });
  });

  it('reads a refusal from a model that has worked as a refusal of the tool', async () => {
    const { llm, requests } = setup(script(ok(), apiError(403, 'Permission denied.')));
    await llm.generateText({ tier: 'fast', prompt: 'x' });
    await expect(
      llm.generateText({ tier: 'fast', prompt: 'x', grounding: { urlContext: true } }),
    ).rejects.toMatchObject({ code: 'grounding_unavailable' });
    expect(requests).toHaveLength(2);
  });

  it('leaves an unrelated bad request alone', async () => {
    const { llm } = setup(() => apiError(400, 'Invalid value at contents[0].'));
    await expect(
      llm.generateText({ tier: 'fast', prompt: 'x', grounding: { googleSearch: true } }),
    ).rejects.toMatchObject({ code: 'upstream' });
  });
});
