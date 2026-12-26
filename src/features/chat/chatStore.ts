/**
 * The conversations, one per trip, and the streams that fill them. The words are saved on this
 * device (`storage.ts`); everything else in a reply lasts as long as the tab.
 */

import { create } from 'zustand';
import { newId } from '../../../shared/id.ts';
import { streamChat, type ChatEvent } from '../../lib/api/endpoints.ts';
import { isAbortError, toApiError } from '../../lib/api/errors.ts';
import { getProfileForRequest, useProfileStore } from '../../lib/stores/profile.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import type { PinnedContext } from './context.ts';
import { planSignature } from './proposalView.ts';
import { buildChatRequest, type ContextChoice } from './request.ts';
import {
  CHAT_STORAGE_KEY,
  MAX_STORED_MESSAGES,
  forgetConversations,
  isStorable,
  readConversation,
  readRaw,
  restoreEntry,
  writeConversation,
  type StoredMessage,
} from './storage.ts';
import {
  hasAnswer,
  newReply,
  reduceReply,
  type Entry,
  type ReplyAction,
  type ReplyEntry,
  type UserEntry,
} from './thread.ts';

/** How long to wait when the server says "too many" without saying how long. */
const DEFAULT_WAIT_SECONDS = 30;
const NO_ENTRIES: Entry[] = [];

const runs = new Map<string, { controller: AbortController; replyId: string }>();
/** The stored string as last read or written here: a different one means another tab wrote. */
let lastRaw: string | null | undefined;
/** Trips that were removed while this page was open. */
const removed = new Set<string>();

export const isStreaming = (entries: readonly Entry[]) => {
  const last = entries.at(-1);
  return last?.role === 'model' && last.status === 'streaming';
};

interface ChatState {
  threads: Record<string, Entry[]>;
  drafts: Record<string, string>;
  /** What the latest "ask about this" pointed at, per trip. */
  pinned: Record<string, PinnedContext>;
  /** Time (epoch ms) before which the server does not want another message. */
  waitUntil: number;
  /** False where the place provider's terms do not allow keeping words written from its results. */
  keepPlaceAnswers: boolean;
  load: (tripId: string) => void;
  setDraft: (tripId: string, text: string) => void;
  pin: (tripId: string, context: PinnedContext) => void;
  /** False when nothing was sent: empty, a reply still arriving, or asked to wait. */
  send: (tripId: string, text: string, context: ContextChoice) => boolean;
  /** Asks the last question again. */
  retry: (tripId: string, context: ContextChoice) => boolean;
  stop: (tripId: string) => void;
  /** Returns how to bring the conversation back, if there was one. */
  clear: (tripId: string) => (() => void) | undefined;
}

/** Stored words, with the richer copy this tab holds wherever it has one. */
function merge(mine: Entry[], stored: StoredMessage[]): Entry[] {
  const byId = new Map(mine.map((entry) => [entry.id, entry]));
  const merged = stored.map((message) => byId.get(message.id) ?? restoreEntry(message));
  const ids = new Set(merged.map((entry) => entry.id));
  // What storage cannot hold (a reply arriving, one that failed without a word) keeps its place.
  mine.forEach((entry, index) => {
    const streaming = entry.role === 'model' && entry.status === 'streaming';
    if (ids.has(entry.id) || (!streaming && isStorable(entry))) return;
    const before = merged.findIndex((other) => other.id === mine[index - 1]?.id);
    if (before !== -1) merged.splice(before + 1, 0, entry);
    else if (streaming) merged.push(...mine.slice(index - 1, index + 1));
    else return;
    ids.add(entry.id);
  });
  return merged;
}

export const useChatStore = create<ChatState>()((set, get) => {
  /** Takes in what another tab wrote. Call before changing a conversation. */
  const sync = () => {
    const raw = readRaw();
    if (raw === undefined || raw === lastRaw) return;
    lastRaw = raw;
    const threads = { ...get().threads };
    for (const [tripId, entries] of Object.entries(threads)) {
      const stored = readConversation(tripId);
      if (stored) threads[tripId] = merge(entries, stored);
    }
    set({ threads });
  };

  const entriesOf = (tripId: string) => get().threads[tripId] ?? NO_ENTRIES;

  const put = (tripId: string, entries: Entry[]) =>
    set((s) => ({ threads: { ...s.threads, [tripId]: entries.slice(-MAX_STORED_MESSAGES) } }));

  const persist = (tripId: string) => {
    writeConversation(tripId, entriesOf(tripId), new Date(), get().keepPlaceAnswers);
    lastRaw = readRaw();
  };

  const change = (tripId: string, replyId: string, action: ReplyAction) => {
    const entries = entriesOf(tripId);
    const index = entries.findIndex((entry) => entry.id === replyId);
    const reply = entries[index];
    if (reply?.role !== 'model') return;
    const next = reduceReply(reply, action);
    if (next !== reply) put(tripId, entries.with(index, next));
  };

  const finish = (tripId: string, replyId: string, action: Extract<ReplyAction, { type: 'settle' }>) => {
    sync();
    change(tripId, replyId, action);
    persist(tripId);
  };

  const receive = (tripId: string, replyId: string, basis: string, event: ChatEvent) => {
    const reply = entriesOf(tripId).find((entry) => entry.id === replyId);
    // Stopped, or cleared away: what is still in flight has no effect.
    if (reply?.role !== 'model' || reply.status !== 'streaming') return;

    if (event.type === 'proposal') {
      const trips = useTripsStore.getState();
      const proposalId = trips.addProposal(tripId, event.change, { messageId: replyId });
      change(tripId, replyId, { type: 'proposal', change: event.change, proposalId, basis });
      return;
    }
    if (event.type === 'places') {
      const ui = useUiStore.getState();
      // Another trip may be on screen by now; its map is not ours to draw on.
      if (ui.tripId === tripId || ui.tripId === null) {
        ui.setPreviewPlaces({ source: 'chat', places: event.places });
      }
    }
    // Kept as suggestions only: nothing is remembered until the traveler says so.
    if (event.type === 'memory') useProfileStore.getState().addSuggestions(event.items);
    change(tripId, replyId, { type: 'event', event });
  };

  /** Sends the last of `history`, a message of the traveler, and fills a reply with what comes. */
  const run = (tripId: string, history: Entry[], kept: ReplyEntry[], context: ContextChoice) => {
    const reply = newReply(newId('msg'), new Date().toISOString());
    put(tripId, [...history, ...kept, reply]);
    persist(tripId);

    const controller = new AbortController();
    runs.set(tripId, { controller, replyId: reply.id });

    const trips = useTripsStore.getState();
    trips.syncFromStorage();
    const trip = useTripsStore.getState().trips[tripId];
    // What the agent sees: an edit made while it answers must show on its suggestion.
    const basis = trip ? planSignature(trip) : '';
    const request = buildChatRequest({
      entries: history,
      kept,
      trip,
      profile: useProfileStore.getState().learningEnabled ? getProfileForRequest() : undefined,
      context,
      statusOf: (id) => trips.proposalsFor(tripId).find((p) => p.id === id)?.status,
    });

    void streamChat(request, {
      signal: controller.signal,
      onEvent: (event) => receive(tripId, reply.id, basis, event),
    })
      .then(() => finish(tripId, reply.id, { type: 'settle', status: 'done' }))
      .catch((error: unknown) => {
        if (isAbortError(error)) {
          finish(tripId, reply.id, { type: 'settle', status: 'stopped' });
          return;
        }
        const { code, message, retryable, retryAfterSeconds } = toApiError(error);
        if (code === 'rate_limited') {
          set({ waitUntil: Date.now() + (retryAfterSeconds ?? DEFAULT_WAIT_SECONDS) * 1000 });
        }
        finish(tripId, reply.id, {
          type: 'settle',
          status: 'failed',
          error: { code, message, retryable },
        });
        giveBack(tripId, reply.id);
      })
      .finally(() => {
        if (runs.get(tripId)?.replyId === reply.id) runs.delete(tripId);
      });
  };

  /** A message that got no answer at all goes back into the box, unless something else is there. */
  const giveBack = (tripId: string, replyId: string) => {
    const entries = entriesOf(tripId);
    const index = entries.findIndex((entry) => entry.id === replyId);
    const reply = entries[index];
    const question = entries[index - 1];
    if (reply?.role !== 'model' || question?.role !== 'user' || hasAnswer(reply)) return;
    if (!get().drafts[tripId]?.trim()) get().setDraft(tripId, question.text);
  };

  const busy = (tripId: string) => isStreaming(entriesOf(tripId)) || Date.now() < get().waitUntil;

  return {
    threads: {},
    drafts: {},
    pinned: {},
    waitUntil: 0,
    keepPlaceAnswers: true,

    load: (tripId) => {
      sync();
      if (get().threads[tripId]) return;
      put(tripId, (readConversation(tripId) ?? []).map(restoreEntry));
    },

    setDraft: (tripId, text) => set((s) => ({ drafts: { ...s.drafts, [tripId]: text } })),

    pin: (tripId, context) => set((s) => ({ pinned: { ...s.pinned, [tripId]: context } })),

    send: (tripId, text, context) => {
      const content = text.trim();
      get().load(tripId);
      if (!content || busy(tripId)) return false;

      const entries = entriesOf(tripId);
      const last = entries.at(-1);
      const previous = entries.at(-2);
      // The same words again, when they got no answer, take the place of the first attempt.
      let history = entries;
      if (last?.role === 'user' && last.text === content) history = entries.slice(0, -1);
      else if (
        last?.role === 'model' &&
        last.status === 'failed' &&
        !hasAnswer(last) &&
        previous?.role === 'user' &&
        previous.text === content
      ) {
        history = entries.slice(0, -2);
      }
      const message: UserEntry = {
        role: 'user',
        id: newId('msg'),
        text: content,
        createdAt: new Date().toISOString(),
      };
      // Only what is sent leaves the box: a tapped suggestion keeps what was being typed.
      if (get().drafts[tripId]?.trim() === content) get().setDraft(tripId, '');
      run(tripId, [...history, message], [], context);
      return true;
    },

    retry: (tripId, context) => {
      sync();
      if (busy(tripId)) return false;
      const entries = entriesOf(tripId);
      const at = entries.findLastIndex((entry) => entry.role === 'user');
      const question = entries[at];
      if (question?.role !== 'user') return false;
      // A reply that offered a change or a live answer stays; a plain failed attempt makes way.
      const kept = entries
        .slice(at + 1)
        .filter(
          (entry): entry is ReplyEntry =>
            entry.role === 'model' &&
            entry.parts.some((part) => part.kind === 'proposal' || part.kind === 'grounded'),
        );
      if (get().drafts[tripId]?.trim() === question.text) get().setDraft(tripId, '');
      run(tripId, entries.slice(0, at + 1), kept, context);
      return true;
    },

    stop: (tripId) => {
      const active = runs.get(tripId);
      if (!active) return;
      runs.delete(tripId);
      active.controller.abort();
      finish(tripId, active.replyId, { type: 'settle', status: 'stopped' });
    },

    clear: (tripId) => {
      get().load(tripId);
      get().stop(tripId);
      const before = entriesOf(tripId);
      if (before.length === 0) return undefined;
      put(tripId, []);
      persist(tripId);
      useUiStore.getState().clearPreviewPlaces('chat');
      return () => {
        sync();
        put(tripId, [...before, ...entriesOf(tripId)]);
        persist(tripId);
      };
    },
  };
});

/** One trip's conversation, read from storage the first time it is asked for. */
export const useThread = (tripId: string) => useChatStore((s) => s.threads[tripId] ?? NO_ENTRIES);

function onPageHide(event: PageTransitionEvent): void {
  const { threads, keepPlaceAnswers } = useChatStore.getState();
  // A reply still arriving is saved as far as it got.
  for (const [tripId, entries] of Object.entries(threads)) {
    if (isStreaming(entries)) writeConversation(tripId, entries, new Date(), keepPlaceAnswers);
  }
  if (event.persisted) return;
  // Deleting a trip can be undone only while the page lives; after that its conversation goes too.
  // A trip another tab has just made is not a deleted one.
  useTripsStore.getState().syncFromStorage();
  const { trips, persistError } = useTripsStore.getState();
  if (persistError) return;
  // With no trips at all, only a removal seen here counts: the list may just not have been read.
  const listed = Object.keys(trips).length > 0;
  forgetConversations((id) => Object.hasOwn(trips, id) || !(listed || removed.has(id)));
}

useTripsStore.subscribe((state, previous) => {
  if (state.trips === previous.trips) return;
  for (const id of Object.keys(previous.trips)) if (!Object.hasOwn(state.trips, id)) removed.add(id);
});

function onStorage(event: StorageEvent): void {
  if (event.key !== null && event.key !== CHAT_STORAGE_KEY) return;
  const { threads, load } = useChatStore.getState();
  const [first] = Object.keys(threads);
  if (first) load(first);
}

window.addEventListener('pagehide', onPageHide);
window.addEventListener('storage', onStorage);

/** Forgets every conversation, stored ones included (sign-out, "delete my data"). */
export function clearChatHistory(): void {
  for (const tripId of runs.keys()) useChatStore.getState().stop(tripId);
  forgetConversations(() => false);
  lastRaw = readRaw();
  useChatStore.setState({ threads: {}, drafts: {}, pinned: {} });
}

/** For tests: everything this module holds in memory. Storage is left as it is. */
export function resetChatStore(): void {
  for (const active of runs.values()) active.controller.abort();
  runs.clear();
  removed.clear();
  lastRaw = undefined;
  useChatStore.setState({ threads: {}, drafts: {}, pinned: {}, waitUntil: 0 });
}
