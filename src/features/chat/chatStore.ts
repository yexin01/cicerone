/**
 * The conversations of this visit, one per trip, in memory only: replies may hold provider content
 * that must not be stored.
 */

import { create } from 'zustand';
import { streamChat } from '../../lib/api/endpoints.ts';
import { isAbortError, toApiError } from '../../lib/api/errors.ts';
import { getProfileForRequest, useProfileStore } from '../../lib/stores/profile.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { itineraryForRequest } from '../../lib/trip/itinerary.ts';
import { destinationNow } from '../../lib/trip/selectors.ts';
import type { ChatEvent } from '../../lib/api/endpoints.ts';
import { describeOps } from '../../../shared/engine/ops.ts';
import { newId } from '../../../shared/id.ts';
import type { ChatRequest, GroundedAnswer } from '../../../shared/api.ts';
import type { PlaceSummary, SourceRef } from '../../../shared/schemas.ts';

/** The server takes at most 60; older turns add little. */
const HISTORY = 20;

export interface ToolLine {
  id: string;
  label: string;
  status: 'start' | 'done' | 'error';
}

export interface ChatReply {
  id: string;
  role: 'model';
  text: string;
  tools: ToolLine[];
  places: PlaceSummary[];
  proposals: Array<{ id: string; lines: string[] }>;
  grounded: GroundedAnswer[];
  sources: SourceRef[];
  prompts: string[];
  status: 'streaming' | 'done' | 'stopped' | 'failed';
  error?: string;
}

export interface ChatQuestion {
  id: string;
  role: 'user';
  text: string;
}

export type ChatEntry = ChatQuestion | ChatReply;

interface ChatState {
  threads: Record<string, ChatEntry[]>;
  /** What is typed but not sent, kept while the panel is closed. */
  drafts: Record<string, string>;
  setDraft: (tripId: string, text: string) => void;
  send: (tripId: string, text: string) => void;
  stop: (tripId: string) => void;
  /** Asks the last question again, replacing a reply that failed or was stopped. */
  retry: (tripId: string) => void;
}

const running = new Map<string, AbortController>();

const EMPTY: ChatEntry[] = [];

export const useThread = (tripId: string) => useChatStore((s) => s.threads[tripId] ?? EMPTY);

export const isReplying = (thread: ChatEntry[]) => {
  const last = thread.at(-1);
  return last?.role === 'model' && last.status === 'streaming';
};

function reduce(reply: ChatReply, event: ChatEvent, tripId: string): ChatReply {
  switch (event.type) {
    case 'text':
      return { ...reply, text: reply.text + event.delta };
    case 'tool': {
      const line = { id: event.id, label: event.label, status: event.status };
      const known = reply.tools.some((t) => t.id === event.id);
      return {
        ...reply,
        tools: known ? reply.tools.map((t) => (t.id === event.id ? line : t)) : [...reply.tools, line],
      };
    }
    case 'places':
      useUiStore.getState().setPreviewPlaces({ source: 'chat', places: event.places });
      return { ...reply, places: [...reply.places, ...event.places] };
    case 'proposal': {
      const trips = useTripsStore.getState();
      const trip = trips.trips[tripId];
      if (!trip) return reply;
      const lines = describeOps(trip, event.change.ops);
      const id = trips.addProposal(tripId, event.change, { messageId: reply.id });
      if (!id || reply.proposals.some((p) => p.id === id)) return reply;
      return { ...reply, proposals: [...reply.proposals, { id, lines }] };
    }
    case 'memory':
      // Offered for approval, never saved on its own.
      useProfileStore.getState().addSuggestions(event.items);
      return reply;
    case 'grounding':
      return { ...reply, sources: [...reply.sources, ...event.grounding.sources] };
    case 'grounded':
      return { ...reply, grounded: [...reply.grounded, event.answer] };
    case 'suggestions':
      return { ...reply, prompts: event.prompts };
    case 'done':
      return { ...reply, status: 'done' };
    default:
      return reply;
  }
}

function buildRequest(tripId: string, thread: ChatEntry[]): ChatRequest {
  const messages = thread
    .filter((entry) => entry.text.trim() !== '')
    .slice(-HISTORY)
    .map((entry) => ({ role: entry.role, text: entry.text }));
  const trip = useTripsStore.getState().trips[tripId];
  const { selectedDayNumber, selectedActivityId, userLocation } = useUiStore.getState();
  const now = trip ? destinationNow(trip) : null;
  return {
    messages,
    ...(trip ? { itinerary: itineraryForRequest(trip) } : {}),
    profile: getProfileForRequest(),
    context: {
      ...(selectedDayNumber === null ? {} : { selectedDayNumber }),
      ...(selectedActivityId === null ? {} : { selectedActivityId }),
      ...(userLocation ? { userLocation: userLocation.location } : {}),
      ...(now ? { today: now.date, localTime: now.time } : {}),
    },
  };
}

export const useChatStore = create<ChatState>()((set, get) => {
  const patch = (tripId: string, id: string, change: (reply: ChatReply) => ChatReply) =>
    set((s) => ({
      threads: {
        ...s.threads,
        [tripId]: (s.threads[tripId] ?? []).map((e) => (e.id === id && e.role === 'model' ? change(e) : e)),
      },
    }));

  const ask = (tripId: string, history: ChatEntry[], text: string) => {
    const question: ChatQuestion = { id: newId('msg'), role: 'user', text };
    const reply: ChatReply = {
      id: newId('msg'),
      role: 'model',
      text: '',
      tools: [],
      places: [],
      proposals: [],
      grounded: [],
      sources: [],
      prompts: [],
      status: 'streaming',
    };
    const request = buildRequest(tripId, [...history, question]);
    set((s) => ({ threads: { ...s.threads, [tripId]: [...history, question, reply] } }));
    const controller = new AbortController();
    running.set(tripId, controller);
    void streamChat(request, {
      signal: controller.signal,
      onEvent: (event) => {
        if (!controller.signal.aborted) patch(tripId, reply.id, (r) => reduce(r, event, tripId));
      },
    })
      .then(() => patch(tripId, reply.id, (r) => ({ ...r, status: 'done' })))
      .catch((cause: unknown) => {
        const error = toApiError(cause);
        patch(tripId, reply.id, (r) =>
          isAbortError(error)
            ? { ...r, status: 'stopped' }
            : { ...r, status: 'failed', error: error.message },
        );
      })
      .finally(() => {
        if (running.get(tripId) === controller) running.delete(tripId);
      });
  };

  return {
    threads: {},
    drafts: {},
    setDraft: (tripId, text) => set((s) => ({ drafts: { ...s.drafts, [tripId]: text } })),
    send: (tripId, text) => {
      const thread = get().threads[tripId] ?? EMPTY;
      if (!text.trim() || isReplying(thread)) return;
      ask(tripId, thread, text.trim());
    },
    stop: (tripId) => {
      running.get(tripId)?.abort();
      running.delete(tripId);
      const last = get().threads[tripId]?.at(-1);
      if (last) patch(tripId, last.id, (r) => ({ ...r, status: 'stopped' }));
    },
    retry: (tripId) => {
      const thread = get().threads[tripId] ?? EMPTY;
      if (isReplying(thread)) return;
      const at = thread.findLastIndex((e) => e.role === 'user');
      const question = thread[at];
      if (question) ask(tripId, thread.slice(0, at), question.text);
    },
  };
});

/** For tests: stops every stream and forgets every conversation. */
export function resetChatStore(): void {
  for (const controller of running.values()) controller.abort();
  running.clear();
  useChatStore.setState({ threads: {}, drafts: {} });
}
