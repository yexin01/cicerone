/**
 * Fits a long conversation into the model's budget: the first thing the traveler asked, then as many
 * of the latest turns as fit. Client notes (`isSystem`) become context lines, not turns.
 */
import type { ChatMessage } from '../../../shared/schemas.ts';
import { clip } from '../../lib/prompt.ts';
import type { LlmMessage } from '../../types.ts';
import { oneLine } from './text.ts';

export const HISTORY_CHARS = 24_000;
const MESSAGE_CHARS = 4_000;
const CURRENT_CHARS = 8_000;
const FIRST_CHARS = 2_000;
const NOTE_CHARS = 240;
const MAX_NOTES = 8;

export interface ChatHistory {
  /** Ends with the traveler's current message. */
  messages: LlmMessage[];
  notes: string[];
  /** Earlier turns that were left out. */
  omitted: number;
}

export function buildHistory(messages: ChatMessage[], maxChars = HISTORY_CHARS): ChatHistory {
  const current: LlmMessage = { role: 'user', text: clip(messages.at(-1)?.text ?? '', CURRENT_CHARS) };
  const earlier = messages.slice(0, -1);
  const notes = earlier
    .filter((m) => m.isSystem)
    .map((m) => oneLine(m.text, NOTE_CHARS))
    .filter(Boolean)
    .slice(-MAX_NOTES);
  const turns: LlmMessage[] = earlier
    .filter((m) => !m.isSystem && m.text.trim() !== '')
    .map(({ role, text }) => ({ role, text: clip(text, MESSAGE_CHARS) }));

  const firstIndex = turns.findIndex((turn) => turn.role === 'user');
  const opening = turns[firstIndex];
  const first = opening && { ...opening, text: clip(opening.text, FIRST_CHARS) };

  let used = current.text.length + (first?.text.length ?? 0);
  const tail: LlmMessage[] = [];
  for (let i = turns.length - 1; i > firstIndex; i--) {
    const turn = turns[i];
    if (!turn || used + turn.text.length > maxChars) break;
    used += turn.text.length;
    tail.unshift(turn);
  }

  const kept = first ? [first, ...tail] : tail;
  // a conversation opens with the traveler, not with our greeting
  while (kept[0]?.role === 'model') kept.shift();
  return { messages: [...kept, current], notes, omitted: turns.length - kept.length };
}
