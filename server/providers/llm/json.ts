/** Reads the JSON object out of a model reply, even when it is wrapped in a code fence or in prose. */

/** Bounds the work on a reply full of stray braces. */
const MAX_CANDIDATES = 20;

export type ParsedReply = { ok: true; value: unknown } | { ok: false };

function tryParse(text: string): ParsedReply {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

/** Index of the brace that closes the one at `start`, ignoring braces inside strings; -1 if none. */
function closingBrace(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function parseJsonReply(reply: string): ParsedReply {
  const text = reply.trim();
  const whole = tryParse(text);
  if (whole.ok) return whole;

  const fenced = /```(?:json)?[^\S\n]*\n([\s\S]*?)\n?```/i.exec(text)?.[1];
  if (fenced !== undefined) {
    const parsed = tryParse(fenced.trim());
    if (parsed.ok) return parsed;
  }

  let start = text.indexOf('{');
  for (let tries = 0; start >= 0 && tries < MAX_CANDIDATES; tries++) {
    const end = closingBrace(text, start);
    // an unclosed brace means the reply was cut off: an inner object would not be the answer
    if (end < 0) break;
    const parsed = tryParse(text.slice(start, end + 1));
    if (parsed.ok) return parsed;
    start = text.indexOf('{', end + 1);
  }
  return { ok: false };
}
