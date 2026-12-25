import { beforeEach, describe, expect, it, vi } from 'vitest';
import { placeSummary } from '../../test/msw/fixtures.ts';
import {
  CHAT_STORAGE_KEY,
  MAX_STORED_CHARS,
  MAX_STORED_CONVERSATIONS,
  MAX_STORED_MESSAGES,
  forgetConversations,
  readConversation,
  restoreEntry,
  writeConversation,
} from './storage.ts';
import { newReply, reduceReply, type Entry, type ReplyEntry } from './thread.ts';

beforeEach(() => localStorage.clear());

const at = (i: number) => new Date(Date.UTC(2026, 4, 1, 10, 0, i)).toISOString();
const user = (i: number, text = `question ${i}`): Entry => ({
  role: 'user',
  id: `u${i}`,
  text,
  createdAt: at(i),
});
const reply = (i: number, text = `answer ${i}`, status: ReplyEntry['status'] = 'done'): ReplyEntry => ({
  ...newReply(`r${i}`, at(i)),
  status,
  parts: text ? [{ kind: 'text', text }] : [],
});
const stored = () => localStorage.getItem(CHAT_STORAGE_KEY) ?? '';

/** A reply holding every kind of view-time content, each with a marker to look for. */
function richReply(): ReplyEntry {
  let entry = newReply('rich', at(1));
  entry = reduceReply(entry, { type: 'event', event: { type: 'text', delta: 'Plain words.' } });
  entry = reduceReply(entry, {
    type: 'event',
    event: { type: 'places', places: [placeSummary({ name: 'SECRET-PLACE' })] },
  });
  entry = reduceReply(entry, {
    type: 'event',
    event: {
      type: 'grounded',
      answer: {
        text: 'SECRET-ANSWER',
        query: 'SECRET-QUERY',
        generatedAt: at(1),
        grounding: {
          sources: [{ title: 'SECRET-SOURCE', url: 'https://secret.example' }],
          searchEntryPointHtml: '<div>SECRET-HTML</div>',
        },
      },
    },
  });
  entry = reduceReply(entry, {
    type: 'event',
    event: {
      type: 'grounding',
      grounding: { sources: [{ title: 'SECRET-GUIDE', url: 'https://g.example' }] },
    },
  });
  entry = reduceReply(entry, {
    type: 'proposal',
    proposalId: 'p1',
    basis: 'SECRET-BASIS',
    change: { id: 'c', summary: 'SECRET-SUMMARY', ops: [{ op: 'remove_activity', activityId: 'x' }] },
  });
  entry = reduceReply(entry, { type: 'event', event: { type: 'suggestions', prompts: ['SECRET-PROMPT'] } });
  return reduceReply(entry, { type: 'settle', status: 'done' });
}

describe('what is stored', () => {
  it('is the words only, with a note of what is gone', () => {
    writeConversation('t1', [user(0), richReply()]);
    expect(stored()).toContain('Plain words.');
    expect(stored()).not.toContain('SECRET');
    expect(stored()).not.toContain('example');

    const restored = (readConversation('t1') ?? []).map(restoreEntry);
    expect(restored[1]).toMatchObject({
      role: 'model',
      status: 'done',
      parts: [{ kind: 'text', text: 'Plain words.' }],
      dropped: ['places', 'web', 'change'],
    });
  });

  it('keeps a note even when the reply had no words, and drops replies with nothing at all', () => {
    const wordless = { ...richReply(), parts: richReply().parts.filter((p) => p.kind === 'grounded') };
    writeConversation('t1', [user(0), wordless, user(2), reply(3, '', 'failed')]);
    expect((readConversation('t1') ?? []).map((m) => m.id)).toEqual(['u0', 'rich', 'u2']);
  });

  it('marks a reply that was cut short, also one still arriving', () => {
    writeConversation('t1', [user(0), reply(1, 'Half', 'streaming'), user(2), reply(3, 'Part', 'failed')]);
    const restored = (readConversation('t1') ?? []).map(restoreEntry);
    expect(restored.map((e) => (e.role === 'model' ? e.status : 'user'))).toEqual([
      'user',
      'stopped',
      'user',
      'failed',
    ]);
  });

  it('stays within a budget, starting with a question', () => {
    const long = Array.from({ length: 100 }, (_, i) => (i % 2 ? reply(i) : user(i)));
    writeConversation('t1', long);
    const kept = readConversation('t1') ?? [];
    expect(kept.length).toBeLessThanOrEqual(MAX_STORED_MESSAGES);
    expect(kept[0]?.role).toBe('user');
    expect(kept.at(-1)?.id).toBe('r99');

    writeConversation('t1', [
      user(0, 'x'.repeat(8000)),
      ...Array.from({ length: 12 }, (_, i) => user(i + 1, 'y'.repeat(8000))),
    ]);
    const chars = (readConversation('t1') ?? []).reduce((sum, m) => sum + m.text.length, 0);
    expect(chars).toBeLessThanOrEqual(MAX_STORED_CHARS);
    expect(chars).toBeGreaterThan(0);
  });

  it('keeps only the most recently used conversations', () => {
    for (let i = 0; i < MAX_STORED_CONVERSATIONS + 3; i++) {
      writeConversation(`t${i}`, [user(i)], new Date(at(i)));
    }
    expect(readConversation('t0')).toBeNull();
    expect(readConversation('t3')).not.toBeNull();
    expect(readConversation(`t${MAX_STORED_CONVERSATIONS + 2}`)).toHaveLength(1);
  });

  it('keeps an emptied conversation as such, and writes nothing for one never started', () => {
    writeConversation('t1', []);
    expect(localStorage.getItem(CHAT_STORAGE_KEY)).toBeNull();
    writeConversation('t1', [user(0)]);
    writeConversation('t1', []);
    expect(readConversation('t1')).toEqual([]);
  });

  it('forgets the trips it is told to', () => {
    writeConversation('t1', [user(0)]);
    writeConversation('t2', [user(1)]);
    forgetConversations((id) => id === 't2');
    expect(readConversation('t1')).toBeNull();
    expect(readConversation('t2')).toHaveLength(1);
  });
});

describe('damaged or unusable storage', () => {
  it.each(['not json', '42', '{"version":1}', '{"version":1,"conversations":{"t1":7}}'])(
    'reads %s as empty and replaces it',
    (raw) => {
      localStorage.setItem(CHAT_STORAGE_KEY, raw);
      expect(readConversation('t1')).toBeNull();
      writeConversation('t1', [user(0)]);
      expect(readConversation('t1')).toHaveLength(1);
    },
  );

  it('skips the messages it cannot read', () => {
    const messages = [{ nonsense: true }, { id: 'u', role: 'user', text: 'kept', createdAt: at(0) }];
    localStorage.setItem(
      CHAT_STORAGE_KEY,
      JSON.stringify({ version: 1, conversations: { t1: { updatedAt: at(0), messages } } }),
    );
    expect(readConversation('t1')).toEqual([messages[1]]);
  });

  it('never overwrites what a newer version wrote', () => {
    const newer = JSON.stringify({ version: 2, conversations: {} });
    localStorage.setItem(CHAT_STORAGE_KEY, newer);
    writeConversation('t1', [user(0)]);
    forgetConversations(() => false);
    expect(stored()).toBe(newer);
  });

  it('gives up quietly when storage is full or blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(() => writeConversation('t1', [user(0)])).not.toThrow();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    expect(readConversation('t1')).toBeNull();
    expect(() => writeConversation('t1', [user(0)])).not.toThrow();
  });
});
