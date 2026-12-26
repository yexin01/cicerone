/**
 * The provider on the real SDK client with `fetch` replaced: what actually goes over the wire, and how
 * the SDK's own parsing and errors reach the provider.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Env, LlmProvider, LlmToolDef } from '../../types.ts';
import { collect, testContext } from './__fixtures__/fakeGemini.ts';
import { createGeminiProvider } from './gemini.ts';

interface Sent {
  url: URL;
  headers: Headers;
  body: Record<string, unknown>;
}

let sent: Sent[] = [];
let replies: (() => Response)[] = [];

beforeEach(() => {
  sent = [];
  replies = [];
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    sent.push({ url, headers: new Headers(init?.headers), body });
    const reply = replies.shift();
    return reply ? Promise.resolve(reply()) : Promise.reject(new TypeError('fetch failed'));
  });
});

const respond = (status: number, body: unknown) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const answer = (parts: unknown[], extra: Record<string, unknown> = {}) => ({
  candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', ...extra }],
  usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 },
});
const sse =
  (...chunks: unknown[]) =>
  () =>
    new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join(''), {
      headers: { 'content-type': 'text/event-stream' },
    });
const failure = (code: number, message: string, details: unknown[] = []) =>
  respond(code, { error: { code, message, status: 'X', details } });

function provider(env: Partial<Env> = {}) {
  const context = testContext(env);
  return { llm: createGeminiProvider(context.ctx, { retryBaseMs: 1 }) as LlmProvider, ...context };
}

describe('on the wire', () => {
  it('posts to the stable API with the key in a header', async () => {
    replies.push(sse(answer([{ text: 'Ciao' }])));
    const { llm } = provider();

    const result = await llm.generateText({ tier: 'fast', system: 'Be brief.', prompt: 'Hello' });

    expect(result).toMatchObject({ text: 'Ciao', model: 'gemini-helium', usage: { totalTokens: 6 } });
    const [request] = sent;
    expect(request!.url.href).toBe(
      'https://generativelanguage.googleapis.com/v1/models/gemini-helium:streamGenerateContent?alt=sse',
    );
    expect(request!.headers.get('x-goog-api-key')).toBe('test-gemini-key');
    expect(request!.body).toEqual({
      contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
      systemInstruction: { role: 'user', parts: [{ text: 'Be brief.' }] },
      generationConfig: { thinkingConfig: { thinkingLevel: 'LOW' } },
    });
  });

  it('sends the response schema, and moves to v1beta to add Search', async () => {
    replies.push(
      // a long object comes in pieces that are no JSON by themselves
      sse(answer([{ text: '{"a":' }], { finishReason: undefined }), answer([{ text: '"b"}' }])),
      sse(answer([{ text: '{"a":"b"}' }])),
    );
    const { llm } = provider();
    const request = { tier: 'fast' as const, prompt: 'x', schema: z.object({ a: z.string() }) };

    expect(await llm.generateObject(request)).toMatchObject({ object: { a: 'b' } });
    await llm.generateObject({ ...request, grounding: { googleSearch: true } });

    const schema = { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] };
    expect(sent[0]!.body.generationConfig).toMatchObject({
      responseMimeType: 'application/json',
      responseJsonSchema: schema,
    });
    expect(sent[0]!.url.pathname).toBe('/v1/models/gemini-helium:streamGenerateContent');
    expect(sent[1]!.url.pathname).toBe('/v1beta/models/gemini-helium:streamGenerateContent');
    expect(sent[1]!.body.tools).toEqual([{ googleSearch: {} }]);
  });

  it('sends attachments and grounding tools, and reads the grounding back', async () => {
    replies.push(
      sse(
        answer([{ text: 'The Pantheon.' }], {
          groundingMetadata: {
            groundingChunks: [{ web: { uri: 'https://pantheon.example', title: 'Pantheon' } }],
            searchEntryPoint: { renderedContent: '<div></div>' },
          },
          urlContextMetadata: {
            urlMetadata: [
              { retrievedUrl: 'https://rome.example', urlRetrievalStatus: 'URL_RETRIEVAL_STATUS_SUCCESS' },
            ],
          },
        }),
      ),
    );
    const { llm } = provider();

    const result = await llm.generateText({
      tier: 'fast',
      prompt: 'What is this?',
      images: [{ mimeType: 'image/png', dataBase64: 'aGVsbG8=' }],
      media: [{ fileUri: 'https://www.youtube.com/watch?v=abc', seconds: 1800 }],
      grounding: { googleSearch: true, urlContext: true, languageCode: 'en' },
      maxOutputTokens: 900,
    });

    expect(sent[0]!.url.pathname).toBe('/v1beta/models/gemini-helium:streamGenerateContent');
    expect(sent[0]!.body).toMatchObject({
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: 'image/png', data: 'aGVsbG8=' } },
            {
              fileData: { fileUri: 'https://www.youtube.com/watch?v=abc' },
              videoMetadata: { endOffset: '1800s' },
            },
            { text: 'What is this?' },
          ],
        },
      ],
      tools: [{ googleSearch: {} }, { urlContext: {} }],
      toolConfig: { retrievalConfig: { languageCode: 'en' } },
      generationConfig: { maxOutputTokens: 900 },
    });
    expect(result.sources.map((s) => s.url)).toEqual(['https://pantheon.example', 'https://rome.example']);
    expect(result.searchEntryPointHtml).toBe('<div></div>');
  });

  const call = {
    functionCall: { name: 'lookup', args: { q: 'Rome' }, id: 'abc' },
    thoughtSignature: 'c2lnbmF0dXJl',
  };
  const lookup: LlmToolDef<{ q: string }> = {
    name: 'lookup',
    description: 'Looks up.',
    parameters: z.object({ q: z.string() }),
    execute: () => Promise.resolve({ found: true }),
  };
  const conversation = {
    tier: 'smart' as const,
    messages: [{ role: 'user' as const, text: 'hi' }],
    tools: [lookup],
  };

  it('streams a tool round and sends signatures and results back', async () => {
    replies.push(
      sse(answer([{ text: 'Let me look. ' }], { finishReason: undefined }), answer([call])),
      sse(answer([{ text: 'Done.' }])),
    );
    const { llm } = provider();

    const events = await collect(llm.runAgent(conversation));

    expect(events.map((e) => e.type)).toEqual([
      'text-delta',
      'tool-call',
      'tool-result',
      'text-delta',
      'finish',
    ]);
    expect(sent[0]!.url.pathname).toBe('/v1/models/gemini-4-neon:streamGenerateContent');
    expect(sent[0]!.url.searchParams.get('alt')).toBe('sse');
    expect(sent[0]!.body.tools).toEqual([
      {
        functionDeclarations: [
          {
            name: 'lookup',
            description: 'Looks up.',
            parametersJsonSchema: {
              type: 'object',
              properties: { q: { type: 'string' } },
              required: ['q'],
            },
          },
        ],
      },
    ]);
    expect((sent[1]!.body.contents as unknown[]).slice(1)).toEqual([
      { role: 'model', parts: [{ text: 'Let me look. ' }, call] },
      {
        role: 'user',
        parts: [{ functionResponse: { id: 'abc', name: 'lookup', response: { output: { found: true } } } }],
      },
    ]);
  });

  it('hands a conversation to another model without the signatures of the first', async () => {
    replies.push(
      sse(answer([call])),
      failure(404, 'models/gemini-4-neon is not found.'),
      sse(answer([{ text: 'Done.' }])),
    );
    const { llm } = provider();

    const events = await collect(llm.runAgent(conversation));

    expect(events.at(-1)).toMatchObject({ type: 'finish', text: 'Done.', model: 'gemini-4-carbon' });
    expect(sent[2]!.url.pathname).toBe('/v1/models/gemini-4-carbon:streamGenerateContent');
    expect((sent[2]!.body.contents as unknown[])[1]).toEqual({
      role: 'model',
      parts: [{ ...call, thoughtSignature: 'skip_thought_signature_validator' }],
    });
  });

  it('reads the error bodies the SDK passes on', async () => {
    replies.push(
      failure(404, 'models/gemini-4-neon is not found.'),
      failure(429, 'Quota exceeded, limit: 0', [
        { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaValue: '0' }] },
      ]),
      sse(answer([{ text: 'third time' }])),
    );
    const { llm } = provider();
    expect(await llm.generateText({ tier: 'smart', prompt: 'x' })).toMatchObject({ model: 'gemini-helium' });
    expect(sent).toHaveLength(3);
  });

  it('does not let the SDK retry on its own', async () => {
    replies.push(
      ...Array.from({ length: 5 }, () => failure(503, 'overloaded')),
      respond(200, { models: [] }),
      // the three waits for one of them to be free again
      ...Array.from({ length: 3 }, () => failure(503, 'overloaded')),
    );
    const { llm } = provider();
    await expect(llm.generateText({ tier: 'fast', prompt: 'x' })).rejects.toMatchObject({
      code: 'overloaded',
    });
    expect(sent.map((request) => request.url.pathname)).toEqual([
      '/v1/models/gemini-helium:streamGenerateContent',
      '/v1/models/gemini-helium:streamGenerateContent',
      '/v1/models/gemini-4-hydrogen:streamGenerateContent',
      '/v1/models/gemini-4-hydrogen:streamGenerateContent',
      '/v1/models/gemini-3.5-flash-lite:streamGenerateContent',
      '/v1/models',
      ...Array.from({ length: 3 }, (): unknown => expect.stringMatching(/:streamGenerateContent$/)),
    ]);
  });

  // streaming errors come as `text/event-stream`, and the SDK then wraps the JSON body as a string
  const streamFailure =
    (code: number, message: string, details: unknown[] = []) =>
    () =>
      new Response(JSON.stringify({ error: { code, message, status: 'X', details } }, null, 2), {
        status: code,
        headers: { 'content-type': 'text/event-stream' },
      });

  it('reads the details of an error that a streaming call returns', async () => {
    const daily = {
      '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
      violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel', quotaValue: '50' }],
    };
    const exhausted = streamFailure(429, 'You exceeded your current quota.', [daily]);
    replies.push(exhausted, exhausted, exhausted, respond(200, { models: [] }));
    const { llm, logs } = provider();
    await expect(collect(llm.streamText({ tier: 'fast', prompt: 'x' }))).rejects.toMatchObject({
      code: 'rate_limited',
      retryable: false,
    });
    expect(sent).toHaveLength(4);
    expect(logs().at(-1)).toMatchObject({ detail: 'You exceeded your current quota.' });
  });

  it('treats an error inside a stream like any other', async () => {
    const chunkText = JSON.stringify(answer([{ text: 'Hel' }], { finishReason: undefined }));
    const errorText = JSON.stringify({ error: { code: 503, message: 'overloaded', status: 'UNAVAILABLE' } });
    replies.push(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              const bytes = new TextEncoder();
              controller.enqueue(bytes.encode(`data: ${chunkText}\n\n`));
              controller.enqueue(bytes.encode(errorText));
              controller.close();
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    const { llm } = provider();
    const seen: string[] = [];
    await expect(
      (async () => {
        for await (const event of llm.streamText({ tier: 'fast', prompt: 'x' })) seen.push(event.type);
      })(),
    ).rejects.toMatchObject({ code: 'overloaded' });
    expect(seen).toEqual(['text-delta']);
  });

  it('maps a lost connection', async () => {
    const { llm } = provider();
    await expect(llm.generateText({ tier: 'fast', prompt: 'x' })).rejects.toMatchObject({
      code: 'upstream',
      message: 'The AI service could not be reached. Please try again.',
    });
    expect(sent).toHaveLength(3);
  });

  it('describes the tiers from the model list', async () => {
    replies.push(
      respond(200, {
        models: [
          { name: 'models/gemini-helium', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
        ],
      }),
    );
    const { llm } = provider();
    expect(await llm.describe()).toEqual({ smart: 'gemini-helium', fast: 'gemini-helium' });
    expect(sent[0]!.url.pathname).toBe('/v1/models');
  });
});
