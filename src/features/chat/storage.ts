/**
 * The only part of a conversation that outlives the tab: its words. Place cards, live web answers,
 * sources and suggested changes are view-time content and are never written to storage; a restored
 * reply only remembers that it showed them.
 */

import { z } from 'zod';
import { newReply, replyText, type DroppedKind, type Entry, type ReplyEntry } from './thread.ts';

export const CHAT_STORAGE_KEY = 'cicerone.chat.v1';
/** Per trip. */
export const MAX_STORED_MESSAGES = 60;
export const MAX_STORED_CHARS = 40_000;
export const MAX_MESSAGE_CHARS = 8_000;
/** Trips whose conversation is kept, most recently used first. */
export const MAX_STORED_CONVERSATIONS = 12;
const VERSION = 1;

const StoredMessageSchema = z.object({
  id: z.string().min(1).max(100),
  role: z.enum(['user', 'model']),
  text: z.string().max(MAX_MESSAGE_CHARS),
  createdAt: z.string().max(40),
  ended: z.enum(['stopped', 'failed']).optional().catch(undefined),
  dropped: z
    .array(z.enum(['places', 'web', 'change']))
    .optional()
    .catch(undefined),
});
export type StoredMessage = z.infer<typeof StoredMessageSchema>;

interface Conversation {
  updatedAt: string;
  messages: StoredMessage[];
}

const FileSchema = z.object({ version: z.number(), conversations: z.record(z.string(), z.unknown()) });
const ConversationSchema = z.object({ updatedAt: z.string(), messages: z.array(z.unknown()) });

/* ------------------------------------------------------------------ */
/* What is stored                                                      */
/* ------------------------------------------------------------------ */

function droppedFrom(reply: ReplyEntry): DroppedKind[] {
  const kinds = new Set<DroppedKind>(reply.dropped);
  if (reply.sources.length > 0 || reply.searchSuggestions.length > 0) kinds.add('web');
  for (const part of reply.parts) {
    if (part.kind === 'places') kinds.add('places');
    else if (part.kind === 'grounded') kinds.add('web');
    else if (part.kind === 'proposal') kinds.add('change');
  }
  // Always in the order a reader would list them.
  return (['places', 'web', 'change'] as const).filter((kind) => kinds.has(kind));
}

function storedMessage(entry: Entry, keepPlaceAnswers = true): StoredMessage | null {
  if (entry.role === 'user') {
    const { id, role, createdAt } = entry;
    return { id, role, createdAt, text: entry.text.slice(0, MAX_MESSAGE_CHARS) };
  }
  const dropped = droppedFrom(entry);
  // Words written from a place search may name what it found, which some providers do not let us keep.
  const text =
    !keepPlaceAnswers && dropped.includes('places') ? '' : replyText(entry).slice(0, MAX_MESSAGE_CHARS);
  // A reply that never said or showed anything is not worth keeping.
  if (!text && dropped.length === 0) return null;
  return {
    id: entry.id,
    role: 'model',
    createdAt: entry.createdAt,
    text,
    // A reply still arriving when the page is left was cut off.
    ...(entry.status === 'failed' ? { ended: 'failed' } : {}),
    ...(entry.status === 'stopped' || entry.status === 'streaming' ? { ended: 'stopped' } : {}),
    ...(dropped.length > 0 ? { dropped } : {}),
  };
}

/** Whether an entry will be found in storage again. */
export const isStorable = (entry: Entry) => storedMessage(entry) !== null;

/** The latest messages that fit the budget, starting with one of the traveler's. */
function capped(messages: StoredMessage[]): StoredMessage[] {
  const kept = messages.slice(-MAX_STORED_MESSAGES);
  let chars = kept.reduce((sum, m) => sum + m.text.length, 0);
  while (kept.length > 1 && chars > MAX_STORED_CHARS) chars -= kept.shift()?.text.length ?? 0;
  while (kept[0]?.role === 'model') kept.shift();
  return kept;
}

export function restoreEntry(message: StoredMessage): Entry {
  const { id, createdAt, text } = message;
  if (message.role === 'user') return { role: 'user', id, createdAt, text };
  return {
    ...newReply(id, createdAt),
    status: message.ended ?? 'done',
    parts: text ? [{ kind: 'text', text }] : [],
    ...(message.dropped?.length ? { dropped: message.dropped } : {}),
  };
}

/* ------------------------------------------------------------------ */
/* Storage                                                             */
/* ------------------------------------------------------------------ */

/** The stored string: null when there is none, undefined when storage cannot be read. */
export function readRaw(): string | null | undefined {
  try {
    return window.localStorage.getItem(CHAT_STORAGE_KEY);
  } catch {
    return undefined;
  }
}

interface ChatFile {
  conversations: Record<string, Conversation>;
  /** False when a newer version of the app wrote what is there, or nothing can be read. */
  writable: boolean;
}

function parseConversation(value: unknown): Conversation | null {
  const parsed = ConversationSchema.safeParse(value);
  if (!parsed.success) return null;
  return {
    updatedAt: parsed.data.updatedAt,
    messages: parsed.data.messages.flatMap((message) => {
      const result = StoredMessageSchema.safeParse(message);
      return result.success ? [result.data] : [];
    }),
  };
}

function readFile(): ChatFile {
  const raw = readRaw();
  if (raw === undefined) return { conversations: {}, writable: false };
  let json: unknown = null;
  try {
    json = raw === null ? null : JSON.parse(raw);
  } catch {
    // Damaged data is replaced on the next write.
  }
  const file = FileSchema.safeParse(json);
  if (!file.success) return { conversations: {}, writable: true };
  if (file.data.version > VERSION) return { conversations: {}, writable: false };
  const conversations: Record<string, Conversation> = {};
  for (const [tripId, value] of Object.entries(file.data.conversations)) {
    const conversation = parseConversation(value);
    if (conversation) conversations[tripId] = conversation;
  }
  return { conversations, writable: true };
}

function save(conversations: Record<string, Conversation>): boolean {
  try {
    window.localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify({ version: VERSION, conversations }));
    return true;
  } catch {
    return false;
  }
}

/** The stored words of a trip's conversation; null when nothing was ever stored for it. */
export function readConversation(tripId: string): StoredMessage[] | null {
  const { conversations } = readFile();
  return Object.hasOwn(conversations, tripId) ? (conversations[tripId]?.messages ?? null) : null;
}

/**
 * Keeps a conversation's words. An emptied one stays as an empty entry, so that other tabs learn it
 * was cleared. Nothing here throws: a conversation that cannot be saved lives as long as the tab.
 */
export function writeConversation(
  tripId: string,
  entries: readonly Entry[],
  now = new Date(),
  keepPlaceAnswers = true,
): void {
  const { conversations, writable } = readFile();
  if (!writable) return;
  const messages = capped(entries.flatMap((entry) => storedMessage(entry, keepPlaceAnswers) ?? []));
  if (messages.length === 0 && !Object.hasOwn(conversations, tripId)) return;
  const mine: Conversation = { updatedAt: now.toISOString(), messages };
  const others = Object.entries(conversations)
    .filter(([id]) => id !== tripId)
    .sort(([, a], [, b]) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_STORED_CONVERSATIONS - 1);
  // Storage is shared with the trips: when it is full, older conversations make room.
  if (!save({ [tripId]: mine, ...Object.fromEntries(others) })) save({ [tripId]: mine });
}

/** Removes the conversations of trips that are not to be kept. */
export function forgetConversations(keep: (tripId: string) => boolean): void {
  const { conversations, writable } = readFile();
  if (!writable) return;
  const entries = Object.entries(conversations);
  const kept = entries.filter(([tripId]) => keep(tripId));
  if (kept.length < entries.length) save(Object.fromEntries(kept));
}
