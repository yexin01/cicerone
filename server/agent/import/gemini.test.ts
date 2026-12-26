/**
 * The import agents on the real model provider, with only the network client faked: what is sent,
 * and how the provider's replies and failures reach the traveler.
 */
import { FinishReason, UrlRetrievalStatus } from '@google/genai';
import { describe, expect, it } from 'vitest';
import {
  apiError,
  createFakeGemini,
  errorInfo,
  script,
  testContext,
  textReply,
  type Outcome,
  type Handler,
} from '../../providers/llm/__fixtures__/fakeGemini.ts';
import { createGeminiProvider } from '../../providers/llm/gemini.ts';
import { createTestDeps } from '../../testing.ts';
import { stubPlaces, stubWeb } from './__fixtures__/stubs.ts';
import { importBooking, importFromImage, importFromText, importFromUrl } from './index.ts';

const signal = new AbortController().signal;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString('base64');

function setup(outcomes: (Outcome | Handler)[], pages: Parameters<typeof stubWeb>[0] = {}) {
  const fake = createFakeGemini(script(...outcomes));
  const llm = createGeminiProvider(testContext().ctx, { client: fake.client, retryBaseMs: 1 });
  const web = stubWeb(pages);
  const deps = createTestDeps({ llm, web: web.web, places: stubPlaces(() => []).places });
  return { deps, requests: fake.requests };
}

const json = (value: unknown) => textReply(JSON.stringify(value));
const found = (name: string, quote: string) => json({ places: [{ name, quote }] });

describe('imports on the real provider', () => {
  it('sends notes fenced, without tools, with a schema, and checks the answer', async () => {
    const { deps, requests } = setup([found('Pantheon', 'Pantheon at dawn')]);
    const result = await importFromText(deps, { text: 'See the Pantheon at dawn.' }, signal);

    expect(result.item.places?.map((p) => p.name)).toEqual(['Pantheon']);
    const [sent] = requests;
    expect(sent!.config.tools).toBeUndefined();
    expect(sent!.config.responseJsonSchema).toMatchObject({ type: 'object' });
    expect(JSON.stringify(sent!.contents)).toContain('See the Pantheon at dawn.');
  });

  it('sends a screenshot as inline data', async () => {
    const { deps, requests } = setup([json({ places: [{ name: 'Roscioli' }] })]);
    const result = await importFromImage(deps, { imageBase64: PNG, mimeType: 'image/png' }, signal);

    expect(result.item.places?.map((p) => p.name)).toEqual(['Roscioli']);
    expect(requests[0]!.contents[0]!.parts).toContainEqual({
      inlineData: { mimeType: 'image/png', data: PNG },
    });
  });

  it('passes a video by address', async () => {
    const url = 'https://www.youtube.com/watch?v=abcdefghijk';
    const { deps, requests } = setup([json({ places: [{ name: 'Roscioli' }] })], {
      [url]: { via: 'oembed', videoUrl: url, title: 'Rome food' },
    });
    const result = await importFromUrl(deps, { url }, signal);

    expect(result.item.places?.map((p) => p.name)).toEqual(['Roscioli']);
    // hours of it would be billed whole, and not be read in time
    expect(requests[0]!.contents[0]!.parts).toContainEqual({
      fileData: { fileUri: url },
      videoMetadata: { endOffset: '1800s' },
    });
  });

  it('asks for all of a video that is refused in part, as one shorter than the part may be', async () => {
    const url = 'https://www.youtube.com/watch?v=abcdefghijk';
    const answer = json({ places: [{ name: 'Roscioli' }] });
    const { deps, requests } = setup([apiError(400, 'The video is shorter than the end offset.'), answer], {
      [url]: { via: 'oembed', videoUrl: url, title: 'Rome food' },
    });
    const result = await importFromUrl(deps, { url }, signal);

    expect(result.item.places?.map((p) => p.name)).toEqual(['Roscioli']);
    expect(requests[1]!.contents[0]!.parts).toContainEqual({ fileData: { fileUri: url } });
  });

  it('lets the model open a page only this server could not read', async () => {
    const url = 'https://blog.example.com/rome';
    const opened = textReply(JSON.stringify({ contentRead: true, places: [{ name: 'Pantheon' }] }), {
      urlContextMetadata: {
        urlMetadata: [
          { retrievedUrl: url, urlRetrievalStatus: UrlRetrievalStatus.URL_RETRIEVAL_STATUS_SUCCESS },
        ],
      },
    });
    const { deps, requests } = setup([opened], { [url]: 'upstream' });
    const result = await importFromUrl(deps, { url }, signal);

    expect(result.item.places?.map((p) => p.name)).toEqual(['Pantheon']);
    expect(requests[0]!.config.tools).toEqual([{ urlContext: {} }]);
  });

  it('does not believe a page was read when the provider cannot show it', async () => {
    const url = 'https://blog.example.com/rome';
    const { deps } = setup([json({ contentRead: true, places: [{ name: 'Invented' }] })], {
      [url]: 'upstream',
    });
    await expect(importFromUrl(deps, { url }, signal)).rejects.toMatchObject({ code: 'upstream_error' });
  });

  it('has a reply without the list repaired instead of reading it as no places', async () => {
    const { deps, requests } = setup([json({ summary: 'Rome' }), found('Pantheon', 'Pantheon')]);
    const result = await importFromText(deps, { text: 'Pantheon' }, signal);
    expect(result.item.places?.map((p) => p.name)).toEqual(['Pantheon']);
    expect(requests).toHaveLength(2);
  });

  it('leaves the single repair to the provider', async () => {
    const { deps, requests } = setup([textReply('not json'), textReply('still not json')]);
    await expect(importFromText(deps, { text: 'Pantheon' }, signal)).rejects.toMatchObject({
      code: 'invalid_model_output',
    });
    expect(requests).toHaveLength(2);
  });

  it('stops quietly when the traveler leaves during a model turn', async () => {
    const caller = new AbortController();
    const { deps, requests } = setup([
      () => {
        setTimeout(() => caller.abort(), 5);
        return 'hang';
      },
    ]);
    await expect(importFromText(deps, { text: 'Pantheon' }, caller.signal)).rejects.toMatchObject({
      code: 'aborted',
    });
    expect(requests).toHaveLength(1);
  });

  it('explains a refusal', async () => {
    const { deps } = setup([textReply('', { finishReason: FinishReason.SAFETY })]);
    await expect(importBooking(deps, { text: 'Flight AZ 610' }, signal)).rejects.toMatchObject({
      code: 'bad_request',
      message: expect.stringContaining('by hand') as string,
    });
  });

  it('does not suggest trying again when the key is rejected', async () => {
    const { deps } = setup([apiError(400, 'API key not valid.', [errorInfo('API_KEY_INVALID')])]);
    await expect(importFromText(deps, { text: 'Pantheon' }, signal)).rejects.toMatchObject({
      code: 'upstream_error',
      retryable: false,
      message: expect.stringContaining('by hand') as string,
    });
  });
});
