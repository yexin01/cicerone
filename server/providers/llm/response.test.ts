import { FinishReason, UrlRetrievalStatus, type GroundingMetadata } from '@google/genai';
import { describe, expect, it } from 'vitest';
import type { LlmStreamEvent } from '../../types.ts';
import { chunk, collect, reply, setup, textReply, type ReplyExtra } from './__fixtures__/fakeGemini.ts';

const redirect = (id: string) => `https://vertexaisearch.cloud.google.com/grounding-api-redirect/${id}`;

/** The shapes of a Search and Maps grounded answer. */
const grounding: GroundingMetadata = {
  webSearchQueries: ['colosseum opening hours', 'colosseum tickets'],
  groundingChunks: [
    { web: { uri: redirect('a'), title: 'coopculture.it' } },
    { web: { uri: 'https://www.rome.info/colosseum', title: 'Visiting the Colosseum' } },
    { web: { uri: redirect('a'), title: 'coopculture.it' } },
    { web: { uri: redirect('b'), title: 'A page title' } },
    { web: { uri: 'https://example.org/x', domain: 'example.com' } },
    { web: { uri: 'javascript:alert(1)', title: 'bad' } },
    { web: { title: 'no link' } },
    {
      maps: {
        placeId: 'places/ChIJrRMgU7ZhLxMRxAOFkC7I8Sg',
        title: 'Colosseum',
        uri: 'https://maps.google.com/?cid=123',
        text: 'Open 08:30 to 19:00',
      },
    },
    { maps: { placeId: 'places/ChIJrRMgU7ZhLxMRxAOFkC7I8Sg', title: 'Colosseum again' } },
    { maps: { title: 'Somewhere', uri: 'data:text/html,x' } },
  ],
  searchEntryPoint: { renderedContent: '<div>Search suggestions</div>' },
};

const expected = {
  sources: [
    { title: 'coopculture.it', url: redirect('a'), domain: 'coopculture.it', kind: 'web' },
    {
      title: 'Visiting the Colosseum',
      url: 'https://www.rome.info/colosseum',
      domain: 'rome.info',
      kind: 'web',
    },
    { title: 'A page title', url: redirect('b'), kind: 'web' },
    { title: 'example.com', url: 'https://example.org/x', domain: 'example.com', kind: 'web' },
  ],
  places: [
    {
      placeId: 'ChIJrRMgU7ZhLxMRxAOFkC7I8Sg',
      title: 'Colosseum',
      uri: 'https://maps.google.com/?cid=123',
      text: 'Open 08:30 to 19:00',
    },
    { title: 'Somewhere' },
  ],
  searchQueries: ['colosseum opening hours', 'colosseum tickets'],
  searchEntryPointHtml: '<div>Search suggestions</div>',
};

const ask = { tier: 'fast' as const, prompt: 'x', grounding: { googleSearch: true } };

describe('grounding metadata', () => {
  it('becomes de-duplicated sources, places, queries and the search entry point', async () => {
    const { llm } = setup(() => textReply('It opens at 08:30.', { groundingMetadata: grounding }));
    const result = await llm.generateText(ask);
    expect(result).toMatchObject(expected);
    expect(result.sources).toHaveLength(4);
    expect(result.places).toHaveLength(2);
  });

  it('adds the pages URL context actually read', async () => {
    const urlContextMetadata: ReplyExtra['urlContextMetadata'] = {
      urlMetadata: [
        {
          retrievedUrl: 'https://www.rome.info/colosseum',
          urlRetrievalStatus: UrlRetrievalStatus.URL_RETRIEVAL_STATUS_SUCCESS,
        },
        {
          retrievedUrl: 'https://paywalled.example/x',
          urlRetrievalStatus: UrlRetrievalStatus.URL_RETRIEVAL_STATUS_PAYWALL,
        },
      ],
    };
    const { llm } = setup(() => textReply('x', { urlContextMetadata }));
    expect((await llm.generateText(ask)).sources).toEqual([
      { title: 'rome.info', url: 'https://www.rome.info/colosseum', domain: 'rome.info', kind: 'web' },
    ]);
  });

  it('is empty without grounding', async () => {
    const { llm } = setup(() => textReply('x'));
    const result = await llm.generateText(ask);
    expect(result).toEqual({ text: 'x', sources: [], places: [], model: 'gemini-helium', usage: undefined });
  });
});

describe('streaming', () => {
  it('yields deltas and one finish event with everything aggregated', async () => {
    const [first, ...rest] = grounding.groundingChunks!;
    const usage = (candidatesTokenCount: number) => ({
      promptTokenCount: 10,
      toolUsePromptTokenCount: 5,
      candidatesTokenCount,
      thoughtsTokenCount: 3,
      totalTokenCount: 18 + candidatesTokenCount,
    });
    const { llm, requests } = setup(() => [
      chunk([{ text: 'thinking about it', thought: true }], { usage: usage(0) }),
      chunk([{ text: 'It ' }], { usage: usage(1) }),
      chunk([{ text: 'opens ' }], { groundingMetadata: { groundingChunks: [first!] } }),
      chunk([{ text: '' }]),
      reply([{ text: 'early.' }, { text: '', thoughtSignature: 'sig' }], {
        groundingMetadata: { ...grounding, groundingChunks: rest },
        usage: usage(4),
      }),
    ]);

    const events = await collect(llm.streamText(ask));

    expect(requests[0]!.stream).toBe(true);
    expect(events.slice(0, -1)).toEqual([
      { type: 'text-delta', text: 'It ' },
      { type: 'text-delta', text: 'opens ' },
      { type: 'text-delta', text: 'early.' },
    ]);
    const finish = events.at(-1) as Extract<LlmStreamEvent, { type: 'finish' }>;
    expect(finish.type).toBe('finish');
    expect(finish.result).toMatchObject({ ...expected, text: 'It opens early.', model: 'gemini-helium' });
    expect(finish.result.usage).toEqual({
      inputTokens: 15,
      outputTokens: 4,
      thoughtTokens: 3,
      totalTokens: 22,
    });
  });

  it('accepts an answer that hit the output limit', async () => {
    const { llm } = setup(() => textReply('half an ans', { finishReason: FinishReason.MAX_TOKENS }));
    expect((await llm.generateText(ask)).text).toBe('half an ans');
  });

  it('never passes on text that came with a safety verdict', async () => {
    const { llm } = setup(() => [
      chunk([{ text: 'fine ' }]),
      reply([{ text: 'not fine' }], { finishReason: FinishReason.SAFETY }),
    ]);
    const events: LlmStreamEvent[] = [];
    await expect(
      (async () => {
        for await (const event of llm.streamText(ask)) events.push(event);
      })(),
    ).rejects.toMatchObject({ code: 'safety_blocked' });
    expect(events).toEqual([{ type: 'text-delta', text: 'fine ' }]);
  });
});
