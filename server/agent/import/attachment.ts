/**
 * Uploaded pictures and PDFs: checked by size and by their first bytes before they reach the model,
 * which accepts PNG, JPEG, WebP, HEIC, HEIF and (for confirmations) PDF.
 */
import { AppError } from '../../lib/errors.ts';
import type { LlmImage } from '../../types.ts';

/** A request body may not exceed 4 MB, and base64 adds a third. */
export const MAX_ATTACHMENT_BYTES = 3 * 1024 * 1024;

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif']);
const PDF = 'application/pdf';

/** What the first bytes say a file is, when they say anything. */
function sniff(head: Uint8Array): string | undefined {
  const ascii = String.fromCharCode(...head);
  if (ascii.startsWith('\u0089PNG\r\n\u001a\n')) return 'image/png';
  if (ascii.startsWith('\u00ff\u00d8\u00ff')) return 'image/jpeg';
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return 'image/webp';
  const brand = ascii.slice(4, 12);
  if (/^ftyp(?:heic|heix|hevc|hevx)/.test(brand)) return 'image/heic';
  if (/^ftyp(?:mif1|msf1|heif)/.test(brand)) return 'image/heif';
  if (ascii.startsWith('%PDF')) return PDF;
  return undefined;
}

export function readAttachment(base64: string, mimeType: string, opts: { pdf: boolean }): LlmImage {
  const data = base64.replace(/^data:[^,;]{0,100}(?:;[^,;]{0,100}){0,3},/, '').replace(/\s+/g, '');
  const declared = mimeType.trim().toLowerCase();
  const allowed = (type: string) => IMAGE_TYPES.has(type) || (opts.pdf && type === PDF);
  const accepted = opts.pdf
    ? 'a PNG, JPEG, WebP or HEIC picture or a PDF'
    : 'a PNG, JPEG, WebP or HEIC picture';
  const wrong = () => new AppError('bad_request', `That file cannot be read. Send ${accepted}.`);

  if (!allowed(declared)) throw wrong();
  if (data.length === 0 || data.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw wrong();
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  if (Math.floor((data.length * 3) / 4) - padding > MAX_ATTACHMENT_BYTES) {
    throw new AppError('too_large', 'That file is larger than 3 MB. Send a smaller screenshot or one page.');
  }

  const head = Uint8Array.from(Buffer.from(data.slice(0, 32), 'base64'));
  // markup (HTML, SVG) is not a picture whatever it is called
  if (head[0] === 0x3c) throw wrong();
  const actual = sniff(head);
  if (actual && !allowed(actual)) {
    throw new AppError('bad_request', 'That is a PDF. Use the booking import for confirmations.');
  }
  if (declared === PDF && actual !== PDF) throw wrong();
  return { mimeType: actual ?? declared, dataBase64: data };
}
