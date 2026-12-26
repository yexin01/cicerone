import { afterEach, describe, expect, it, vi } from 'vitest';
import { boundedFetch, signedFetch } from './client.ts';

afterEach(() => vi.unstubAllGlobals());

const answer = (body: BodyInit | null, init?: ResponseInit) =>
  vi.stubGlobal('fetch', (_input: unknown, { signal }: RequestInit) => {
    if (body instanceof ReadableStream) {
      signal!.addEventListener('abort', () => void stalled!.error(new DOMException('', 'AbortError')));
    }
    return Promise.resolve(new Response(body, init));
  });
let stalled: ReadableStreamDefaultController<Uint8Array> | undefined;

describe('requests to Supabase', () => {
  it('end when an answer stops halfway', async () => {
    answer(
      new ReadableStream<Uint8Array>({
        start(controller) {
          stalled = controller;
          controller.enqueue(new TextEncoder().encode('[{"id":'));
        },
      }),
    );
    await expect(boundedFetch(20)('https://project.example')).rejects.toThrow();
  });

  it('end with the sync that made them', async () => {
    vi.stubGlobal(
      'fetch',
      (_input: unknown, { signal }: RequestInit) =>
        new Promise((_, reject) => {
          signal!.addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
        }),
    );
    const stop = new AbortController();
    const request = boundedFetch(60_000)('https://project.example', { signal: stop.signal });
    stop.abort();
    await expect(request).rejects.toThrow();
  });

  it('keep the answer as it was', async () => {
    answer('[1]', { status: 206, headers: { 'content-range': '0-0/2' } });
    const response = await boundedFetch(1000)('https://project.example');
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('0-0/2');
    await expect(response.json()).resolves.toEqual([1]);

    answer(null, { status: 204 });
    await expect(boundedFetch(1000)('https://project.example')).resolves.toMatchObject({ status: 204 });
  });

  it('never ask the tables as a stranger, to whom they look empty', async () => {
    const send = vi.fn<typeof fetch>(() => Promise.resolve(new Response('[]')));
    const ask = (path: string, bearer?: string) =>
      signedFetch('public-key', send)(`https://project.example${path}`, {
        headers: new Headers(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      });
    await expect(ask('/rest/v1/travels?select=id', 'public-key')).rejects.toThrow();
    // The library may leave the header out for the newer kind of key.
    await expect(ask('/rest/v1/travels?select=id')).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();

    await ask('/rest/v1/travels?select=id', 'a-session');
    // Signing in, and opening a shared trip, need no session.
    await ask('/auth/v1/token', 'public-key');
    await ask('/rest/v1/rpc/get_shared_travel', 'public-key');
    expect(send).toHaveBeenCalledTimes(3);
  });
});
