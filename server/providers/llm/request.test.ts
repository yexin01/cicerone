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
      media: [video, { fileUri: 'files/abc', mimeType: 'video/mp4' }],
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
          { fileData: { fileUri: 'files/abc', mimeType: 'video/mp4' } },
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
  const maps = { geminiMapsGrounding: true };

  it('declares the grounding tools with the location bias', async () => {
    const grounding = {
      googleSearch: true,
      googleMaps: { near: { lat: 41.9, lng: 12.5 } },
      urlContext: true,
      languageCode: 'it',
    };
    const request = await sent({ grounding }, maps);
    expect(request.config.tools).toEqual([{ googleSearch: {} }, { googleMaps: {} }, { urlContext: {} }]);
    expect(request.config.toolConfig).toEqual({
      retrievalConfig: { latLng: { latitude: 41.9, longitude: 12.5 }, languageCode: 'it' },
    });
  });

  it('declares Maps without a location', async () => {
    const request = await sent({ grounding: { googleMaps: true } }, maps);
    expect(request.config.tools).toEqual([{ googleMaps: {} }]);
    expect(request.config).not.toHaveProperty('toolConfig');
  });

  it.each([
    [{ geminiSearchGrounding: false }, { googleSearch: true }],
    [{ geminiMapsGrounding: false }, { googleMaps: true }],
    [{ geminiMapsGrounding: false }, { googleSearch: true, googleMaps: { near: { lat: 1, lng: 2 } } }],
  ])('refuses without calling the API when %o', async (env, grounding) => {
    const { llm, requests } = setup(ok, { env });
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
    const { llm, requests } = setup(() => zeroQuota(), { env: maps });
    const grounded = { tier: 'fast' as const, prompt: 'x', grounding: { googleMaps: true } };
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
    const { llm } = setup(({ config }) =>
      config.tools ? apiError(429, 'You exceeded your current quota.', [perMinute, retryInfo('31s')]) : ok(),
    );
    await llm.generateText({ tier: 'fast', prompt: 'x' });
    await expect(llm.generateText(search)).rejects.toMatchObject({ code: 'rate_limited', retryable: true });
    await expect(llm.generateText(search)).rejects.toMatchObject({ code: 'rate_limited', retryable: true });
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
