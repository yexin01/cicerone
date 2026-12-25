import { describe, expect, it } from 'vitest';
import type { ProposedChange } from '../../../shared/ops.ts';
import type { ChatEvent } from '../../lib/api/endpoints.ts';
import { placeSummary } from '../../test/msw/fixtures.ts';
import {
  hasAnswer,
  newReply,
  reduceReply,
  replyText,
  type ReplyAction,
  type ReplyEntry,
  type ReplyPart,
} from './thread.ts';

const start = () => newReply('r1', '2026-05-01T10:00:00.000Z');
const event = (value: ChatEvent): ReplyAction => ({ type: 'event', event: value });
const run = (...actions: ReplyAction[]): ReplyEntry => actions.reduce(reduceReply, start());
const text = (delta: string) => event({ type: 'text', delta });
const tool = (id: string, status: 'start' | 'done' | 'error', summary?: string) =>
  event({
    type: 'tool',
    id,
    name: 'lookup_places',
    status,
    label: `Looking up ${id}`,
    ...(summary ? { summary } : {}),
  });
const kinds = (reply: ReplyEntry) => reply.parts.map((part) => part.kind);
const steps = (reply: ReplyEntry) =>
  reply.parts.flatMap((part) => (part.kind === 'tool' ? [[part.id, part.status, part.summary]] : []));
const change: ProposedChange = {
  id: 'chg-1',
  summary: 'Drop the Uffizi',
  ops: [{ op: 'remove_activity', activityId: 'uffizi' }],
};
const proposal: ReplyAction = { type: 'proposal', change, proposalId: 'p1', basis: 'b' };
const settle = (status: 'done' | 'stopped' | 'failed'): ReplyAction => ({
  type: 'settle',
  status,
  ...(status === 'failed' ? { error: { code: 'upstream_error', message: 'Busy.', retryable: true } } : {}),
});

describe('text', () => {
  it('joins consecutive deltas, and keeps what comes after a card apart', () => {
    const reply = run(
      text('Hello '),
      text('there.'),
      event({ type: 'places', places: [placeSummary()] }),
      text('Bye.'),
    );
    expect(kinds(reply)).toEqual(['text', 'places', 'text']);
    expect(reply.parts[0]).toEqual({ kind: 'text', text: 'Hello there.' });
    expect(replyText(reply)).toBe('Hello there.\n\nBye.');
  });

  it('ignores empty deltas, and whitespace alone is not an answer', () => {
    const reply = run(text(''), text('  \n'));
    expect(replyText(reply)).toBe('');
    expect(hasAnswer(reply)).toBe(false);
  });
});

describe('tool activity', () => {
  it('updates each step in place, however the calls interleave', () => {
    const reply = run(
      tool('a', 'start'),
      tool('b', 'start'),
      text('Meanwhile.'),
      tool('b', 'error', 'Nothing found'),
      tool('a', 'done', '3 places found'),
    );
    expect(steps(reply)).toEqual([
      ['a', 'done', '3 places found'],
      ['b', 'error', 'Nothing found'],
    ]);
    expect(kinds(reply)).toEqual(['tool', 'tool', 'text']);
  });

  it('accepts an end without a start, and ignores a start after the end', () => {
    const reply = run(tool('a', 'done'), tool('a', 'start'), tool('a', 'error'));
    expect(steps(reply)).toEqual([['a', 'done', undefined]]);
  });

  it('leaves no step running once the reply is over', () => {
    expect(steps(run(tool('a', 'start'), settle('done')))).toEqual([['a', 'done', undefined]]);
    expect(steps(run(tool('a', 'start'), settle('stopped')))).toEqual([['a', 'stopped', undefined]]);
    expect(steps(run(tool('a', 'start'), settle('failed')))).toEqual([['a', 'stopped', undefined]]);
  });
});

describe('cards', () => {
  it('shows a place once', () => {
    const market = placeSummary();
    const museum = placeSummary({ id: 'osm:node/2', name: 'Museum' });
    const reply = run(
      event({ type: 'places', places: [market, market] }),
      event({ type: 'places', places: [market, museum] }),
      event({ type: 'places', places: [museum] }),
      event({ type: 'places', places: [] }),
    );
    expect(reply.parts).toEqual([
      { kind: 'places', places: [market] },
      { kind: 'places', places: [museum] },
    ]);
  });

  it('adds a proposal once, where it arrived', () => {
    const reply = run(text('Here.'), proposal, proposal, text('Done.'));
    expect(kinds(reply)).toEqual(['text', 'proposal', 'text']);
  });

  it('collects memory items without repeats', () => {
    const item = {
      id: 'm1',
      kind: 'like' as const,
      text: 'Gardens',
      source: 'chat' as const,
      confidence: 1,
      createdAt: '2026-05-01T10:00:00Z',
    };
    const reply = run(
      event({ type: 'memory', items: [item] }),
      event({ type: 'memory', items: [item, { ...item, id: 'm2', text: 'Ramen' }] }),
    );
    const items = reply.parts.flatMap((p: ReplyPart) =>
      p.kind === 'memory' ? p.items.map((i) => i.text) : [],
    );
    expect(items).toEqual(['Gardens', 'Ramen']);
  });

  it('keeps a grounded answer exactly as sent, once', () => {
    const answer = {
      text: '  Line one.\n\n**Line two.**  ',
      grounding: { sources: [] },
      generatedAt: '2026-05-01T10:00:00Z',
    };
    const reply = run(event({ type: 'grounded', answer }), event({ type: 'grounded', answer }));
    expect(reply.parts).toEqual([{ kind: 'grounded', answer }]);
    expect(replyText(reply)).toBe('');
    expect(hasAnswer(reply)).toBe(true);
  });

  it('merges sources and keeps every Search Suggestions block', () => {
    const grounding = (url: string, html?: string) =>
      event({
        type: 'grounding',
        grounding: { sources: [{ title: url, url }], ...(html ? { searchEntryPointHtml: html } : {}) },
      });
    const reply = run(
      grounding('https://a.example', '<p>one</p>'),
      grounding('https://a.example', '<p>one</p>'),
      grounding('https://b.example', '<p>two</p>'),
    );
    expect(reply.sources.map((s) => s.url)).toEqual(['https://a.example', 'https://b.example']);
    expect(reply.searchSuggestions).toEqual(['<p>one</p>', '<p>two</p>']);
    expect(hasAnswer(reply)).toBe(true);
  });

  it('keeps the latest follow-up questions, tidied and at most four', () => {
    const reply = run(
      event({ type: 'suggestions', prompts: ['old'] }),
      event({ type: 'suggestions', prompts: [' One ', 'One', '', 'Two'] }),
    );
    expect(reply.prompts).toEqual(['One', 'Two']);
  });
});

describe('the end of a reply', () => {
  it('is done on `done`, and nothing arriving later changes it', () => {
    const reply = run(text('Yes.'), event({ type: 'done' }));
    expect(reply.status).toBe('done');
    for (const late of [text(' And'), tool('z', 'start'), proposal, settle('failed')]) {
      expect(reduceReply(reply, late)).toBe(reply);
    }
  });

  it('keeps what arrived when it fails mid-stream', () => {
    const reply = run(text('Rome is'), tool('a', 'start'), settle('failed'), text(' lovely.'));
    expect(reply.status).toBe('failed');
    expect(reply.error).toEqual({ code: 'upstream_error', message: 'Busy.', retryable: true });
    expect(replyText(reply)).toBe('Rome is');
  });

  it('keeps what arrived when it is stopped', () => {
    const reply = run(text('Rome is'), settle('stopped'), text(' lovely.'), settle('done'));
    expect(reply.status).toBe('stopped');
    expect(reply.error).toBeUndefined();
    expect(replyText(reply)).toBe('Rome is');
  });
});
