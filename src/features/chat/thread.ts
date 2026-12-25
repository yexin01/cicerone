/**
 * The conversation as the chat shows it, and how a reply is built from the stream. Everything here
 * is pure: proposals, map pins and memory suggestions are the store's business.
 */

import type { GroundedAnswer } from '../../../shared/api.ts';
import type { ProposedChange } from '../../../shared/ops.ts';
import type { MemoryItem } from '../../../shared/profile.ts';
import type { PlaceSummary, SourceRef } from '../../../shared/schemas.ts';
import type { ChatEvent } from '../../lib/api/endpoints.ts';

export type ReplyStatus = 'streaming' | 'done' | 'stopped' | 'failed';

export interface ReplyError {
  code: string;
  /** Safe to show. */
  message: string;
  retryable: boolean;
}

export interface ToolPart {
  kind: 'tool';
  id: string;
  name: string;
  label: string;
  status: 'running' | 'done' | 'error' | 'stopped';
  summary?: string;
}

export interface ProposalPart {
  kind: 'proposal';
  change: ProposedChange;
  /** Its id in the trips store; null when it could not be kept there. */
  proposalId: string | null;
  /** The plan as it was when the change was suggested (`planSignature`). */
  basis: string;
}

export type ReplyPart =
  | { kind: 'text'; text: string }
  | ToolPart
  | { kind: 'places'; places: PlaceSummary[] }
  | ProposalPart
  | { kind: 'grounded'; answer: GroundedAnswer }
  | { kind: 'memory'; items: MemoryItem[] };

/** View-time content that a reload drops. */
export type DroppedKind = 'places' | 'web' | 'change';

export interface UserEntry {
  role: 'user';
  id: string;
  text: string;
  createdAt: string;
}

export interface ReplyEntry {
  role: 'model';
  id: string;
  createdAt: string;
  status: ReplyStatus;
  error?: ReplyError;
  /** In the order they arrived. */
  parts: ReplyPart[];
  /** Sources of `grounding` events. */
  sources: SourceRef[];
  /** Google Search Suggestions that came with them: shown as sent, in a sandbox. */
  searchSuggestions: string[];
  /** Follow-up questions offered with the reply. */
  prompts: string[];
  /** Set on replies read back from storage: what they showed and no longer can. */
  dropped?: DroppedKind[];
}

export type Entry = UserEntry | ReplyEntry;

export type ReplyAction =
  | { type: 'event'; event: ChatEvent }
  /** A `proposal` event, once the store has registered the change. */
  | { type: 'proposal'; change: ProposedChange; proposalId: string | null; basis: string }
  | { type: 'settle'; status: 'done' | 'stopped' | 'failed'; error?: ReplyError };

const MAX_PROMPTS = 4;
const MAX_PROMPT_CHARS = 200;

export const newReply = (id: string, createdAt: string): ReplyEntry => ({
  role: 'model',
  id,
  createdAt,
  status: 'streaming',
  parts: [],
  sources: [],
  searchSuggestions: [],
  prompts: [],
});

/** What the reply said in words, without the cards around them. */
export function replyText(reply: ReplyEntry): string {
  return reply.parts
    .flatMap((part) => (part.kind === 'text' && part.text.trim() ? [part.text.trim()] : []))
    .join('\n\n');
}

/** Whether there is anything to see besides activity lines. */
export function hasAnswer(reply: ReplyEntry): boolean {
  return (
    Boolean(reply.dropped?.length) ||
    reply.sources.length > 0 ||
    reply.searchSuggestions.length > 0 ||
    reply.parts.some((part) => (part.kind === 'text' ? part.text.trim() !== '' : part.kind !== 'tool'))
  );
}

const placeKey = (place: PlaceSummary) => `${place.provider}:${place.id}`;

function append(reply: ReplyEntry, part: ReplyPart): ReplyEntry {
  return { ...reply, parts: [...reply.parts, part] };
}

function addText(reply: ReplyEntry, delta: string): ReplyEntry {
  if (!delta) return reply;
  const last = reply.parts.at(-1);
  if (last?.kind !== 'text') return append(reply, { kind: 'text', text: delta });
  return { ...reply, parts: [...reply.parts.slice(0, -1), { kind: 'text', text: last.text + delta }] };
}

function addTool(reply: ReplyEntry, event: Extract<ChatEvent, { type: 'tool' }>): ReplyEntry {
  const step: ToolPart = {
    kind: 'tool',
    id: event.id,
    name: event.name,
    label: event.label,
    status: event.status === 'start' ? 'running' : event.status,
    ...(event.summary ? { summary: event.summary } : {}),
  };
  const index = reply.parts.findIndex((part) => part.kind === 'tool' && part.id === event.id);
  if (index === -1) return append(reply, step);
  const known = reply.parts[index] as ToolPart;
  // A late or repeated "start" must not restart a finished step.
  if (known.status !== 'running') return reply;
  return { ...reply, parts: reply.parts.with(index, step) };
}

function addPlaces(reply: ReplyEntry, places: PlaceSummary[]): ReplyEntry {
  const shown = new Set(
    reply.parts.flatMap((part) => (part.kind === 'places' ? part.places.map(placeKey) : [])),
  );
  const fresh = places.filter((place) => {
    const key = placeKey(place);
    if (shown.has(key)) return false;
    shown.add(key);
    return true;
  });
  return fresh.length > 0 ? append(reply, { kind: 'places', places: fresh }) : reply;
}

function addMemory(reply: ReplyEntry, items: MemoryItem[]): ReplyEntry {
  const offered = new Set(
    reply.parts.flatMap((part) => (part.kind === 'memory' ? part.items.map((item) => item.id) : [])),
  );
  const fresh = items.filter((item) => {
    if (offered.has(item.id)) return false;
    offered.add(item.id);
    return true;
  });
  return fresh.length > 0 ? append(reply, { kind: 'memory', items: fresh }) : reply;
}

function addSources(reply: ReplyEntry, sources: SourceRef[], suggestions: string | undefined): ReplyEntry {
  const known = new Set(reply.sources.map((source) => source.url));
  const fresh = sources.filter((source) => {
    if (known.has(source.url)) return false;
    known.add(source.url);
    return true;
  });
  return {
    ...reply,
    sources: [...reply.sources, ...fresh],
    searchSuggestions:
      suggestions && !reply.searchSuggestions.includes(suggestions)
        ? [...reply.searchSuggestions, suggestions]
        : reply.searchSuggestions,
  };
}

function addGrounded(reply: ReplyEntry, answer: GroundedAnswer): ReplyEntry {
  const repeat = reply.parts.some(
    (part) =>
      part.kind === 'grounded' &&
      part.answer.text === answer.text &&
      part.answer.generatedAt === answer.generatedAt,
  );
  return repeat ? reply : append(reply, { kind: 'grounded', answer });
}

const cleanPrompts = (prompts: string[]) =>
  [...new Set(prompts.map((p) => p.trim().slice(0, MAX_PROMPT_CHARS)).filter(Boolean))].slice(0, MAX_PROMPTS);

function settle(reply: ReplyEntry, status: 'done' | 'stopped' | 'failed', error?: ReplyError): ReplyEntry {
  return {
    ...reply,
    status,
    ...(status === 'failed' && error ? { error } : {}),
    // Nothing is left running once the reply is over.
    parts: reply.parts.map((part) =>
      part.kind === 'tool' && part.status === 'running'
        ? { ...part, status: status === 'done' ? 'done' : 'stopped' }
        : part,
    ),
  };
}

function applyEvent(reply: ReplyEntry, event: ChatEvent): ReplyEntry {
  switch (event.type) {
    case 'text':
      return addText(reply, event.delta);
    case 'tool':
      return addTool(reply, event);
    case 'places':
      return addPlaces(reply, event.places);
    case 'memory':
      return addMemory(reply, event.items);
    case 'grounding':
      return addSources(reply, event.grounding.sources, event.grounding.searchEntryPointHtml);
    case 'grounded':
      return addGrounded(reply, event.answer);
    case 'suggestions':
      return { ...reply, prompts: cleanPrompts(event.prompts) };
    case 'done':
      return settle(reply, 'done');
    case 'proposal':
      // Arrives as a `proposal` action, which carries the store's id.
      return reply;
  }
}

/** A finished, stopped or failed reply no longer changes: whatever arrives late is dropped. */
export function reduceReply(reply: ReplyEntry, action: ReplyAction): ReplyEntry {
  if (reply.status !== 'streaming') return reply;
  switch (action.type) {
    case 'event':
      return applyEvent(reply, action.event);
    case 'proposal': {
      const { change, proposalId, basis } = action;
      const repeat = reply.parts.some((part) => part.kind === 'proposal' && part.change.id === change.id);
      return repeat ? reply : append(reply, { kind: 'proposal', change, proposalId, basis });
    }
    case 'settle':
      return settle(reply, action.status, action.error);
  }
}
