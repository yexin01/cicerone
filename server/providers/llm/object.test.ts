/** `generateObject`: JSON mode, parsing and the repair loop. */
import { FinishReason } from '@google/genai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { LlmObjectRequest } from '../../types.ts';
import { apiError, retryInfo, script, setup, textReply } from './__fixtures__/fakeGemini.ts';
import { toGeminiSchema } from './schema.ts';

afterEach(() => vi.useRealTimers());

const City = z.object({ city: z.string().min(1), days: z.number().int().min(1) });
const valid = '{"city":"Rome","days":3}';

const ask = (extra: Partial<LlmObjectRequest<z.infer<typeof City>>> = {}) => ({
  tier: 'fast' as const,
  prompt: 'Extract the trip.',
  schema: City,
  ...extra,
});

describe('generateObject', () => {
  it('asks for JSON with the sanitized schema and returns the validated object', async () => {
    const { llm, requests } = setup(() => textReply(valid));
    const result = await llm.generateObject(ask({ system: 'S' }));
    expect(result).toMatchObject({
      object: { city: 'Rome', days: 3 },
      rawText: valid,
      model: 'gemini-helium',
    });
    expect(result).not.toHaveProperty('text');
    expect(requests[0]!.config).toMatchObject({
      systemInstruction: 'S',
      responseMimeType: 'application/json',
      responseJsonSchema: toGeminiSchema(City),
    });
    expect(requests[0]!.config).not.toHaveProperty('httpOptions');
  });

  it('reads a fenced reply wrapped in prose', async () => {
    const { llm, requests } = setup(() => textReply(`Here it is:\n\`\`\`json\n${valid}\n\`\`\``));
    expect((await llm.generateObject(ask())).object).toEqual({ city: 'Rome', days: 3 });
    expect(requests).toHaveLength(1);
  });

  it('repairs an invalid reply by showing the model its output and the errors', async () => {
    const { llm, requests } = setup(script(textReply('{"city":"Rome","days":0}'), textReply(valid)));
    const result = await llm.generateObject(ask());
    expect(result.object.days).toBe(3);
    expect(requests).toHaveLength(2);
    const [prompt, previous, complaint] = requests[1]!.contents;
    expect(prompt).toEqual(requests[0]!.contents[0]);
    expect(previous).toEqual({ role: 'model', parts: [{ text: '{"city":"Rome","days":0}' }] });
    expect(complaint!.role).toBe('user');
    expect(complaint!.parts![0]!.text).toContain('did not match the required format');
    expect(complaint!.parts![0]!.text).toContain('at days');
  });

  it('echoes the previous reply verbatim, signature included, and adds up usage', async () => {
    const parts = [{ text: 'not json', thoughtSignature: 'sig-1' }];
    const usage = { promptTokenCount: 10, candidatesTokenCount: 4, totalTokenCount: 14 };
    const first = textReply('', { usage });
    first.candidates![0]!.content!.parts = parts;
    const { llm, requests } = setup(script(first, textReply(valid, { usage })));
    const result = await llm.generateObject(ask());
    expect(requests[1]!.contents[1]).toEqual({ role: 'model', parts });
    expect(requests[1]!.contents[2]!.parts![0]!.text).toContain('was not valid JSON');
    expect(result.usage).toMatchObject({ inputTokens: 20, outputTokens: 8, totalTokens: 28 });
  });

  it('asks for a shorter answer when the reply was cut off', async () => {
    const cut = textReply('{"city":"Ro', { finishReason: FinishReason.MAX_TOKENS });
    const { llm, requests } = setup(script(cut, textReply(valid)));
    await llm.generateObject(ask({ maxOutputTokens: 5 }));
    expect(requests[1]!.contents[2]!.parts![0]!.text).toContain('cut off');
  });

  it.each([
    [undefined, 2],
    [0, 1],
    [2, 3],
  ])('gives up with invalid_output after maxRepairs=%s', async (maxRepairs, attempts) => {
    const { llm, requests, lines } = setup(() => textReply('{"city":"Atlantis-secret","days":"x"}'));
    await expect(llm.generateObject(ask({ maxRepairs }))).rejects.toMatchObject({
      code: 'invalid_output',
      retryable: false,
      message: 'The AI model did not return data in the expected format.',
    });
    expect(requests).toHaveLength(attempts);
    // the log says which fields failed, not what was in them
    expect(lines.join('\n')).toContain('days: invalid_type');
    expect(lines.join('\n')).not.toContain('Atlantis');
  });

  it('awaits asynchronous refinements', async () => {
    const schema = City.refine(async (value) => Promise.resolve(value.days < 5), 'too long');
    const { llm } = setup(script(textReply('{"city":"Rome","days":9}'), textReply(valid)));
    await expect(llm.generateObject({ tier: 'fast', prompt: 'x', schema })).resolves.toMatchObject({
      object: { days: 3 },
    });
  });

  it('sends the schema as text once the API has refused it', async () => {
    const schema = City.describe('refused');
    const refusal = apiError(400, 'The specified schema produces a constraint with too many states.');
    const { llm, requests } = setup(script(refusal, textReply(valid), textReply(valid)));

    await llm.generateObject({ tier: 'fast', prompt: 'x', system: 'S', schema });
    await llm.generateObject({ tier: 'fast', prompt: 'y', schema });

    expect(requests).toHaveLength(3);
    expect(requests[0]!.config.responseJsonSchema).toBeDefined();
    for (const request of requests.slice(1)) {
      expect(request.config).not.toHaveProperty('responseJsonSchema');
      expect(request.config.responseMimeType).toBe('application/json');
      expect(request.config.systemInstruction).toContain('"required":["city","days"]');
    }
    expect(requests[1]!.config.systemInstruction).toMatch(/^S\n\n/);
  });

  it('still sends the schema as such to a model that has not refused it', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-01T00:00:00Z') });
    let isBusy = true;
    const { llm, requests } = setup(({ model, config }) => {
      if (model === 'gemini-helium')
        return isBusy ? apiError(429, 'x', [retryInfo('60s')]) : textReply(valid);
      return config.responseJsonSchema ? apiError(400, 'The schema has too many states.') : textReply(valid);
    });
    const request = { tier: 'fast' as const, prompt: 'x', schema: City.describe('refused by one') };
    await llm.generateObject(request);
    await llm.generateObject(request);
    isBusy = false;
    vi.setSystemTime(new Date('2027-01-01T00:01:01Z'));
    await llm.generateObject(request);
    expect(requests.map((r) => [r.model, Boolean(r.config.responseJsonSchema)])).toEqual([
      ['gemini-helium', true],
      ['gemini-4-hydrogen', true],
      ['gemini-4-hydrogen', false],
      ['gemini-4-hydrogen', false],
      ['gemini-helium', true],
    ]);
  });

  it('knows who refused the schema when another one answers in the end', async () => {
    vi.useFakeTimers({ now: new Date('2027-01-01T00:00:00Z') });
    let isSilent = true;
    const { llm, requests } = setup(({ model, config }) => {
      if (model === 'gemini-helium') return isSilent && config.responseJsonSchema ? 'hang' : textReply(valid);
      return apiError(400, 'The schema has too many states.');
    });
    const request = { tier: 'fast' as const, thinking: 'off' as const, prompt: 'x' };
    const schema = City.describe('refused by the next');
    const result = llm.generateObject({ ...request, schema });
    await vi.advanceTimersByTimeAsync(12_100);
    expect(await result).toMatchObject({ model: 'gemini-helium' });
    isSilent = false;
    await llm.generateObject({ ...request, schema });
    expect(requests.map((r) => [r.model, Boolean(r.config.responseJsonSchema)])).toEqual([
      ['gemini-helium', true],
      ['gemini-helium', true],
      ['gemini-4-hydrogen', true],
      ['gemini-helium', false],
      ['gemini-helium', true],
    ]);
  });

  it('tries the schema as text on a bare 400, and remembers only if that helped', async () => {
    const bare = () => apiError(400, 'Request contains an invalid argument.');
    const ok = () => textReply(valid);
    const { llm, requests } = setup(script(bare(), bare(), ok(), bare(), ok(), ok()));
    const request = { tier: 'fast' as const, prompt: 'x', schema: City.describe('bare') };

    // the text form fails too, so the schema was not the problem and stays native
    await expect(llm.generateObject(request)).rejects.toMatchObject({ code: 'upstream' });
    await llm.generateObject(request);
    // here the text form works, so it is used from now on
    await llm.generateObject(request);
    await llm.generateObject(request);

    const native = requests.map((r) => Boolean(r.config.responseJsonSchema));
    expect(native).toEqual([true, false, true, true, false, false]);
  });

  it('combines a schema with Search over v1beta on models that can', async () => {
    const { llm, requests } = setup(() =>
      textReply(valid, { groundingMetadata: { webSearchQueries: ['rome'] } }),
    );
    const result = await llm.generateObject(ask({ grounding: { googleSearch: true } }));
    expect(result.searchQueries).toEqual(['rome']);
    expect(requests[0]!.config).toMatchObject({
      tools: [{ googleSearch: {} }],
      responseMimeType: 'application/json',
      httpOptions: { apiVersion: 'v1beta' },
    });
  });

  it('refuses the combination on a model that cannot', async () => {
    const { llm, requests } = setup(() => textReply(valid), { env: { geminiModelFast: 'gemini-2.0-flash' } });
    await expect(llm.generateObject(ask({ grounding: { googleSearch: true } }))).rejects.toMatchObject({
      code: 'unsupported',
    });
    expect(requests).toHaveLength(0);
  });

  it('reports a rejected combination as unsupported', async () => {
    const { llm } = setup(() =>
      apiError(400, 'Tool use with a response mime type application/json is unsupported'),
    );
    await expect(llm.generateObject(ask({ grounding: { googleSearch: true } }))).rejects.toMatchObject({
      code: 'unsupported',
    });
  });
});
