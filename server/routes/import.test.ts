/** The four import endpoints: success in demo mode, and how their failures reach the client. */
import { describe, expect, it } from 'vitest';
import {
  API_PATHS,
  ImportBookingResponseSchema,
  ImportResponseSchema,
  type ApiErrorBody,
} from '../../shared/api.ts';
import { failingLlm, stubWeb } from '../agent/import/__fixtures__/stubs.ts';
import { createApp } from '../app.ts';
import { createTestDeps, postJson } from '../testing.ts';
import type { AppDeps } from '../types.ts';

const app = createApp(createTestDeps());

async function failure(path: string, body: unknown, over: Partial<AppDeps> = {}) {
  const res = await createApp(createTestDeps(over)).request(path, postJson(body));
  const { error } = (await res.json()) as ApiErrorBody;
  return { status: res.status, code: error.code, message: error.message };
}

describe('import routes', () => {
  it.each([
    ['a long run of digits', API_PATHS.importBooking, '1'.repeat(30_000)],
    ['a list line that is mostly blanks', API_PATHS.importText, `-${' '.repeat(28_000)}x:`],
    ['a wall of capitals', API_PATHS.importText, 'A'.repeat(28_000)],
    ['thousands of capitalised words', API_PATHS.importBooking, 'Aa '.repeat(9000)],
  ])('reads %s quickly in the demo as well', async (_label, path, text) => {
    const started = performance.now();
    const res = await app.request(path, postJson({ text }));
    expect(res.status).toBe(200);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it.each([
    [API_PATHS.importUrl, { url: 'https://blog.example.com/lisbon' }, ImportResponseSchema],
    [API_PATHS.importText, { text: 'Colosseum, then Da Enzo al 29' }, ImportResponseSchema],
    [API_PATHS.importImage, { imageBase64: 'aGVsbG8=', mimeType: 'image/png' }, ImportResponseSchema],
    [API_PATHS.importBooking, { text: 'Flight AZ 611 JFK -> FCO 2027-04-05' }, ImportBookingResponseSchema],
    // a screenshot or PDF of the confirmation is enough: no text has to come with it
    [
      API_PATHS.importBooking,
      { imageBase64: 'aGVsbG8=', mimeType: 'image/png' },
      ImportBookingResponseSchema,
    ],
  ])('answers %s in demo mode', async (path, body, schema) => {
    const res = await app.request(path, postJson(body));
    expect(res.status).toBe(200);
    expect(schema.safeParse(await res.json()).success).toBe(true);
  });

  it.each([
    ['blocked_url', 400, 'blocked_url'],
    ['too_large', 413, 'too_large'],
    ['timeout', 504, 'timeout'],
    ['unsupported', 400, 'bad_request'],
    ['upstream', 502, 'upstream_error'],
  ] as const)('maps a %s page to %i %s', async (thrown, status, code) => {
    const url = 'https://example.com/x';
    const web = stubWeb({ [url]: thrown }).web;
    expect(await failure(API_PATHS.importUrl, { url }, { web, llm: null })).toMatchObject({ status, code });
  });

  it('reads the names in a plain sentence in demo mode', async () => {
    const res = await app.request(
      API_PATHS.importText,
      postJson({ text: 'Lunch at Trattoria Da Enzo, then Giardino degli Aranci', destinationHint: 'Rome' }),
    );
    const { item } = ImportResponseSchema.parse(await res.json());
    expect(item.places?.map((place) => place.name)).toEqual(['Trattoria Da Enzo', 'Giardino degli Aranci']);
  });

  it('refuses private addresses in demo mode', async () => {
    for (const url of ['http://localhost/x', 'http://169.254.169.254/latest/meta-data/']) {
      expect(await failure(API_PATHS.importUrl, { url })).toMatchObject({ status: 400, code: 'blocked_url' });
    }
  });

  it('maps model failures without repeating what the provider said', async () => {
    const result = await failure(
      API_PATHS.importText,
      { text: 'the Pantheon' },
      { llm: failingLlm('rate_limited').llm },
    );
    expect(result).toMatchObject({ status: 429, code: 'rate_limited' });
    expect(result.message).not.toContain('upstream detail');
  });

  it('says when a model is needed, and still reads files without one', async () => {
    expect(await failure(API_PATHS.importText, { text: 'the Pantheon' }, { llm: null })).toMatchObject({
      status: 503,
      code: 'llm_not_configured',
    });
    const res = await createApp(createTestDeps({ llm: null })).request(
      API_PATHS.importText,
      postJson({ text: 'name,url\nPantheon,' }),
    );
    expect(res.status).toBe(200);
  });

  it.each([
    [API_PATHS.importUrl, { url: 'not a url' }],
    [API_PATHS.importUrl, { url: `https://example.com/${'a'.repeat(2100)}` }],
    [API_PATHS.importUrl, { url: 'file:///etc/passwd' }],
    [API_PATHS.importText, { text: '' }],
    [API_PATHS.importText, { text: 'x'.repeat(200_001) }],
    [API_PATHS.importImage, { imageBase64: 'aGVsbG8=', mimeType: 'image/svg+xml' }],
    [API_PATHS.importImage, { imageBase64: '<<<', mimeType: 'image/png' }],
    [API_PATHS.importBooking, { text: 'x'.repeat(30_001) }],
    [API_PATHS.importBooking, {}],
    [API_PATHS.importBooking, { text: '  \n ' }],
    [API_PATHS.importBooking, { mimeType: 'image/png' }],
  ])('rejects bad input to %s', async (path, body) => {
    expect(await failure(path, body)).toMatchObject({ status: 400, code: 'bad_request' });
  });

  it('rejects oversized uploads', async () => {
    const overSchema = { imageBase64: 'A'.repeat(6_000_001), mimeType: 'image/png' };
    expect((await failure(API_PATHS.importImage, overSchema)).status).toBeGreaterThanOrEqual(400);
    const overLimit = { imageBase64: 'A'.repeat(5_700_000), mimeType: 'image/png' };
    expect(['too_large', 'bad_request']).toContain((await failure(API_PATHS.importImage, overLimit)).code);
  });
});
