import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { ChatStreamEvent } from '../../../../shared/api.ts';
import { chatRequest, harness, stubPlaces, summary } from '../testkit.ts';
import {
  capResult,
  defineTool,
  LOOKUP_MS,
  MAX_LOOKUPS,
  MAX_RESULT_CHARS,
  toLlmTools,
  type ChatTool,
} from './turn.ts';

/** Runs the tools of one reply; `call` is for the first of them. */
function run(...tools: ChatTool[]) {
  const h = harness(chatRequest('x'));
  const events: ChatStreamEvent[] = [];
  const calls = toLlmTools(h.turn, tools, (event) => {
    events.push(event);
  }).map(
    (llmTool) =>
      (args: unknown = {}) =>
        llmTool.execute(args, { signal: h.abort.signal }) as Promise<Record<string, unknown>>,
  );
  return { ...h, events, calls, call: calls[0]! };
}

const tool = (
  body: Parameters<typeof defineTool>[0]['run'],
  extra: Partial<Parameters<typeof defineTool>[0]> = {},
) =>
  defineTool({
    name: 't',
    description: 'd',
    parameters: z.object({ n: z.number().optional() }),
    maxCalls: 3,
    lookup: true,
    fallbackLabel: 'Working',
    run: body,
    ...extra,
  });

afterEach(() => vi.useRealTimers());

describe('the tool runner', () => {
  it('turns a thrown error into a result without leaking its message', async () => {
    const t = run(tool(() => Promise.reject(new Error('https://api.example/?key=SECRET failed'))));
    const result = await t.call();
    expect(result).toEqual({ error: expect.any(String) as string });
    expect(JSON.stringify(result)).not.toContain('SECRET');
  });

  it('abandons a call that hangs, and drops what it sends afterwards', async () => {
    vi.useFakeTimers();
    let late: (() => Promise<void> | void) | undefined;
    const t = run(
      tool(
        (_args, { emit }) => {
          late = () => emit({ type: 'suggestions', prompts: ['late'] });
          return new Promise(() => {});
        },
        { timeoutMs: 1_000 },
      ),
    );
    const pending = t.call();
    await vi.advanceTimersByTimeAsync(1_001);
    expect(await pending).toEqual({
      error: expect.stringMatching(/too long/) as string,
      cutShort: 'Took too long',
    });
    await late?.();
    expect(t.events).toEqual([]);
  });

  it('stops at once when the traveler leaves, even if the tool ignores the signal', async () => {
    let seen: AbortSignal | undefined;
    const t = run(
      tool((_args, { signal }) => {
        seen = signal;
        return new Promise(() => {});
      }),
    );
    const pending = t.call();
    t.abort.abort();
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    expect(seen?.aborted).toBe(true);
    await expect(t.call({ n: 2 })).rejects.toMatchObject({ code: 'aborted' });
  });

  it('limits calls per tool and answers a repeated call from the first one', async () => {
    const body = vi.fn(() => Promise.resolve({ ok: true }));
    const t = run(tool(body));
    for (const n of [1, 1, 2, 3]) await t.call({ n });
    expect(body).toHaveBeenCalledTimes(3);
    expect(await t.call({ n: 4 })).toMatchObject({ error: expect.stringMatching(/Too many/) as string });
    expect(await t.call({ n: 1 })).toMatchObject({ ok: true, note: expect.any(String) as string });
  });

  const ok = () => Promise.resolve({ ok: true });
  const enough = { cutShort: 'Left out, to answer sooner' };

  it('looks nothing more up once the traveler has waited long enough, but still drafts the change', async () => {
    vi.useFakeTimers();
    const t = run(
      tool(ok),
      tool(ok, { name: 'change', lookup: false }),
      tool(ok, { name: 'note', lookup: false }),
    );
    // the model may have been slow to begin
    await vi.advanceTimersByTimeAsync(2 * LOOKUP_MS);
    expect(await t.call({ n: 0 })).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(LOOKUP_MS);
    expect(await t.call({ n: 1 })).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(1);
    expect(await t.call({ n: 2 })).toMatchObject({
      ...enough,
      error: expect.stringMatching(/no time left.*propose the change/) as string,
    });
    // what is known already costs no time
    expect(await t.call({ n: 1 })).toMatchObject({ ok: true });
    for (const call of t.calls.slice(1)) expect(await call()).toEqual({ ok: true });
  });

  it('still drafts the change after as many look-ups as one reply may make', async () => {
    const t = run(tool(ok, { maxCalls: MAX_LOOKUPS + 1 }), tool(ok, { name: 'change', lookup: false }));
    for (let n = 0; n < MAX_LOOKUPS; n++) expect(await t.call({ n })).toEqual({ ok: true });
    expect(await t.call({ n: MAX_LOOKUPS })).toMatchObject(enough);
    expect(await t.calls[1]?.()).toEqual({ ok: true });
  });

  it('lets a failed call be retried', async () => {
    const body = vi.fn().mockRejectedValueOnce(new Error('flaky')).mockResolvedValue({ ok: true });
    const t = run(tool(body));
    await t.call({ n: 1 });
    expect(await t.call({ n: 1 })).toEqual({ ok: true });
  });

  it('parses the arguments itself, dropping unknown fields', async () => {
    const body = vi.fn(() => Promise.resolve({}));
    const t = run(tool(body));
    await t.call({ n: 1, place: { id: 'x' } });
    expect(body).toHaveBeenCalledWith({ n: 1 }, expect.anything());
    expect(await t.call({ n: 'one' })).toEqual({
      error: expect.stringMatching(/Invalid arguments/) as string,
    });
  });

  it('keeps large results small', async () => {
    const huge = { items: Array.from({ length: 200 }, (_, i) => ({ i, text: 'x'.repeat(5_000) })) };
    expect(JSON.stringify(capResult(huge)).length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    const wide = Object.fromEntries(Array.from({ length: 3_000 }, (_, i) => [`k${i}`, 'value']));
    expect(JSON.stringify(capResult(wide)).length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    expect(capResult({ a: 1 })).toEqual({ a: 1 });
  });

  it('runs concurrent calls side by side', async () => {
    const places = stubPlaces({ search: (q) => [summary(`mock:${q.query}`, q.query)] });
    const h = harness(chatRequest('x'), { places: places.provider });
    const [a, b] = await Promise.all([
      h.call('lookup_places', { queries: ['a'] }),
      h.call('lookup_places', { queries: ['b'] }),
    ]);
    const handles = [a, b].map(
      (r) => (r.results as { places: { handle: string }[] }[])[0]?.places[0]?.handle,
    );
    expect(new Set(handles).size).toBe(2);
  });
});
