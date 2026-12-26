/** What is sent with a message: a bounded history, the plan, the traveler and the context. */

import type { z } from 'zod';
import type { ChatRequestSchema } from '../../../shared/api.ts';
import { nowTimeInTimeZone, todayInTimeZone } from '../../../shared/engine/time.ts';
import type { TravelerProfile } from '../../../shared/profile.ts';
import type { ChatMessage, Itinerary, LatLng, PlaceSummary } from '../../../shared/schemas.ts';
import { itineraryForRequest } from '../../lib/trip/itinerary.ts';
import type { ProposalStatus } from '../../lib/stores/trips.ts';
import { replyText, type Entry, type ReplyEntry } from './thread.ts';

/** Turns of the conversation sent along, the opening question included. */
export const HISTORY_MESSAGES = 20;
export const HISTORY_CHARS = 20_000;
export const HISTORY_MESSAGE_CHARS = 4_000;
const NOTE_CHARS = 240;
const MAX_NOTES = 8;

export interface ContextChoice {
  selectedDayNumber?: number;
  selectedActivityId?: string;
  userLocation?: LatLng;
}

type StatusOf = (proposalId: string) => ProposalStatus | undefined;

const note = (text: string): ChatMessage => ({
  role: 'user',
  isSystem: true,
  text: text.slice(0, NOTE_CHARS),
});

const OUTCOME: Record<ProposalStatus, string> = {
  pending: 'has not decided on yet',
  applied: 'applied',
  rejected: 'dismissed',
  failed: 'could not apply',
};

/** What the traveler saw besides words, so that "add the second one" or "do that" make sense. */
function notesFor(reply: ReplyEntry, statusOf: StatusOf): ChatMessage[] {
  return reply.parts.flatMap((part) => {
    if (part.kind === 'proposal') {
      const status = part.proposalId ? statusOf(part.proposalId) : undefined;
      return status ? [note(`Suggested change the traveler ${OUTCOME[status]}: ${part.change.summary}`)] : [];
    }
    if (part.kind === 'grounded') return [note('A live web answer with its sources was shown.')];
    if (part.kind === 'places') {
      // Google names go back to no one; the agent can look such places up again.
      const names = part.places.filter((p: PlaceSummary) => p.provider !== 'google').map((p) => p.name);
      return names.length > 0 ? [note(`Place cards shown: ${names.join('; ')}`)] : [];
    }
    return [];
  });
}

/**
 * The history, ending with the message being sent: the opening question, then as many of the latest
 * turns as fit the budget, with short notes about what was shown. `kept` are earlier replies to that
 * message which stay when it is asked again: without a word about them, the same change is suggested
 * twice.
 */
export function historyFor(
  entries: readonly Entry[],
  statusOf: StatusOf,
  kept: readonly ReplyEntry[] = [],
): ChatMessage[] {
  const all = entries.flatMap((entry): ChatMessage[] => {
    const text = (entry.role === 'user' ? entry.text : replyText(entry)).slice(0, HISTORY_MESSAGE_CHARS);
    const message = text.trim() ? [{ role: entry.role, text, createdAt: entry.createdAt }] : [];
    return entry.role === 'user' ? message : [...message, ...notesFor(entry, statusOf)];
  });
  const current = all.pop();
  if (!current) return [];
  all.push(...kept.flatMap((reply) => notesFor(reply, statusOf)));

  const first = all.find((m) => m.role === 'user' && !m.isSystem);
  let turns = first ? 2 : 1;
  let chars = current.text.length + (first?.text.length ?? 0);
  let notes = 0;
  const tail: ChatMessage[] = [];
  for (let i = all.length - 1; i >= 0; i--) {
    const message = all[i];
    if (!message || message === first) break;
    if (message.isSystem) {
      if (notes++ < MAX_NOTES) tail.unshift(message);
      continue;
    }
    if (turns >= HISTORY_MESSAGES || chars + message.text.length > HISTORY_CHARS) break;
    turns += 1;
    chars += message.text.length;
    tail.unshift(message);
  }
  return [...(first ? [first] : []), ...tail, current];
}

export interface ChatRequestInput {
  /** The conversation up to and including the message being sent. */
  entries: readonly Entry[];
  /** Replies to that message which stay although it is asked again. */
  kept?: readonly ReplyEntry[];
  trip: Itinerary | undefined;
  /** Left out when the traveler switched personalisation off. */
  profile: TravelerProfile | undefined;
  context: ContextChoice;
  statusOf: StatusOf;
  now?: Date;
}

export function buildChatRequest(input: ChatRequestInput): z.input<typeof ChatRequestSchema> {
  const { entries, kept, trip, profile, context, statusOf, now = new Date() } = input;
  return {
    messages: historyFor(entries, statusOf, kept),
    ...(trip ? { itinerary: itineraryForRequest(trip) } : {}),
    ...(profile ? { profile } : {}),
    context: {
      ...context,
      // The traveler's own clock, as the contract asks.
      today: todayInTimeZone(undefined, now),
      localTime: nowTimeInTimeZone(undefined, now),
    },
  };
}
