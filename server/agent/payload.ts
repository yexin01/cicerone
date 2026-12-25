/**
 * How the foundation pipelines pass structured input to the model: instructions followed by one
 * JSON line. The mock handlers read that line back.
 */
import type { MockLlmContext } from '../providers/llm/mock.ts';

const MARKER = 'REQUEST_JSON:';

export function withPayload(instructions: string, payload: unknown): string {
  return `${instructions}\n\n${MARKER}\n${JSON.stringify(payload)}`;
}

export function readPayload<T>(ctx: MockLlmContext): Partial<T> {
  const text = ctx.lastUserText;
  const start = text.lastIndexOf(MARKER);
  if (start < 0) return {};
  try {
    return JSON.parse(text.slice(start + MARKER.length)) as Partial<T>;
  } catch {
    return {};
  }
}

/** Splits text into word-sized stream chunks. */
export function chunks(text: string): string[] {
  return text.match(/\s*\S+\s*/g) ?? [];
}
