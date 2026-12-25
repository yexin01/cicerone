/**
 * Hosted reader (Jina) for pages that only exist after JavaScript runs. The traveler's link leaves
 * for a third party, so this is used only with a configured key and the page says it happened.
 */
import { z } from 'zod';
import type { Http } from '../../lib/http.ts';
import { clip } from '../../lib/prompt.ts';
import { MAX_PAGE_TEXT } from './extract.ts';
import { cleanText, oneLine } from './text.ts';

const ENDPOINT = 'https://r.jina.ai/';
const MAX_BYTES = 2 * 1024 * 1024;

const ReaderSchema = z.object({
  data: z.object({ title: z.string().optional(), content: z.string().optional() }),
});

/** Markdown to plain text; link and image addresses are dropped. Every pattern is bounded. */
export function plainFromMarkdown(markdown: string): string {
  return markdown
    .replace(/!\[[^[\]]{0,500}\]\([^()\s]{0,2000}(?: "[^"\n]{0,200}")?\)/g, ' ')
    .replace(/\[([^[\]]{0,500})\]\([^()\s]{0,2000}(?: "[^"\n]{0,200}")?\)/g, '$1')
    .replace(/<?https?:\/\/[^\s<>)\]]{1,2000}>?/g, ' ')
    .replace(/^ {0,3}#{1,6} /gm, '')
    .replace(/\*\*|__|`/g, '');
}

async function readCapped(res: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += (chunk as Uint8Array).byteLength;
    if (size > MAX_BYTES) throw new Error('reader answer too large');
    chunks.push(chunk as Uint8Array);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export async function readWithJina(
  http: Http,
  apiKey: string,
  url: string,
  signal: AbortSignal,
): Promise<{ title?: string; text: string }> {
  // POST keeps the traveler's link out of our own request logs
  const res = await http.fetchRaw(ENDPOINT, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({ url }),
    redirect: 'error',
    timeoutMs: 12_000,
    retries: 0,
    signal,
    label: 'jina.reader',
  });
  const { data } = ReaderSchema.parse(JSON.parse(await readCapped(res)));
  const content = plainFromMarkdown(clip(data.content ?? '', 200_000));
  return { title: oneLine(data.title, 300), text: clip(cleanText(content), MAX_PAGE_TEXT) };
}
