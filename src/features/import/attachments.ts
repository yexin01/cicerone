/**
 * Files and pictures the traveler hands over, made fit to send: map files and notes are read as
 * text, pictures are scaled down on the device so that they stay under the request limit.
 */

import { MAX_TEXT } from './detect.ts';

/** The server takes this much after base64 decoding. */
export const MAX_ATTACHMENT_BYTES = 3 * 1024 * 1024;
const MAX_BASE64 = 4_200_000;
/** Longer side of a picture that is re-encoded. */
export const MAX_EDGE = 2000;
/** Nothing larger is even opened: decoding it could freeze the page. */
export const MAX_SOURCE_BYTES = 40 * 1024 * 1024;
const MAX_PIXELS = 100_000_000;
const MAX_TEXT_FILE_BYTES = 15 * 1024 * 1024;
/** More entries than are read server side, so that unusable ones do not cost places. */
const KEPT_ENTRIES = 80;

/** A problem with a file, worded for the traveler. */
export class AttachmentError extends Error {
  override name = 'AttachmentError';
}

export type AttachmentKind = 'image' | 'places' | 'pdf' | 'kmz' | 'unsupported';

export const ACCEPTED_FILES =
  'image/png,image/jpeg,image/webp,image/heic,image/heif,.heic,.heif,.kml,.kmz,.gpx,.geojson,.json,.csv,.txt,.md';

const extensionOf = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'heic', 'heif', 'gif', 'bmp', 'avif']);
const TEXT_EXTENSIONS = new Set(['kml', 'gpx', 'geojson', 'json', 'csv', 'tsv', 'txt', 'md']);

export function attachmentKind(file: { name: string; type: string }): AttachmentKind {
  const extension = extensionOf(file.name);
  if (extension === 'kmz' || file.type === 'application/vnd.google-earth.kmz') return 'kmz';
  if (extension === 'pdf' || file.type === 'application/pdf') return 'pdf';
  if (TEXT_EXTENSIONS.has(extension)) return 'places';
  if (IMAGE_EXTENSIONS.has(extension) || file.type.startsWith('image/')) return 'image';
  if (file.type.startsWith('text/')) return 'places';
  return 'unsupported';
}

/* Text files ---------------------------------------------------------------------------------- */

function readAs(file: Blob, how: 'text'): Promise<string>;
function readAs(file: Blob, how: 'dataUrl'): Promise<string>;
function readAs(file: Blob, how: 'buffer'): Promise<ArrayBuffer>;
function readAs(file: Blob, how: 'text' | 'dataUrl' | 'buffer'): Promise<string | ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result ?? '');
    reader.onerror = () => reject(new AttachmentError('That file could not be read from your device.'));
    if (how === 'text') reader.readAsText(file);
    else if (how === 'dataUrl') reader.readAsDataURL(file);
    else reader.readAsArrayBuffer(file);
  });
}

export interface TextFile {
  text: string;
  /** Said when only part of a large file is sent. */
  notice?: string;
}

/** Keeps the first entries of a JSON export. */
function shortenJson(text: string): TextFile | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof json !== 'object' || json === null || !('features' in json) || !Array.isArray(json.features)) {
    return null;
  }
  const features = json.features as unknown[];
  for (let kept = KEPT_ENTRIES; kept > 0; kept = Math.floor(kept / 2)) {
    const shortened = JSON.stringify({ ...json, features: features.slice(0, kept) });
    if (shortened.length <= MAX_TEXT) {
      return { text: shortened, notice: partial(Math.min(kept, features.length), features.length) };
    }
  }
  return null;
}

const partial = (kept: number, total: number) =>
  `This file is large, so only its first ${kept} of ${total} entries were sent.`;

/** Keeps the first waypoints or placemarks of a KML or GPX file, without styles and drawings. */
function shortenXml(text: string): TextFile | null {
  const document = new DOMParser().parseFromString(text, 'application/xml');
  if (document.getElementsByTagName('parsererror').length > 0) return null;
  const all = [...document.getElementsByTagName('*')];
  const root = document.documentElement;
  const gpx = root.localName === 'gpx';
  const entries = all.filter((node) =>
    gpx ? node.localName === 'wpt' || node.localName === 'rtept' : node.localName === 'Placemark',
  );
  if (entries.length === 0) return null;
  const serializer = new XMLSerializer();
  const head = gpx ? '<gpx version="1.1">' : '<kml><Document>';
  const tail = gpx ? '</gpx>' : '</Document></kml>';
  const parts: string[] = [];
  let length = head.length + tail.length;
  for (const entry of entries.slice(0, KEPT_ENTRIES)) {
    const part = serializer.serializeToString(entry);
    if (length + part.length > MAX_TEXT) break;
    parts.push(part);
    length += part.length;
  }
  if (parts.length === 0) return null;
  return { text: `${head}${parts.join('')}${tail}`, notice: partial(parts.length, entries.length) };
}

/** Whole lines of a list, never cutting a quoted cell in half. */
function shortenLines(text: string): TextFile {
  let quoted = false;
  let end = 0;
  for (let i = 0; i < Math.min(text.length, MAX_TEXT); i++) {
    if (text[i] === '"') quoted = !quoted;
    else if (text[i] === '\n' && !quoted) end = i;
  }
  return {
    text: text.slice(0, end || MAX_TEXT),
    notice: 'This file is large, so only its first part was sent.',
  };
}

export async function readTextFile(file: File): Promise<TextFile> {
  if (file.size > MAX_TEXT_FILE_BYTES) {
    throw new AttachmentError(
      'That file is too large to read here. Export a shorter list and add that instead.',
    );
  }
  const text = (await readAs(file, 'text')).replace(/^\uFEFF/, '').trim();
  if (!text) throw new AttachmentError('That file is empty.');
  if (text.slice(0, 4000).includes('\u0000')) {
    throw new AttachmentError('That file is not text, so there is nothing to read in it.');
  }
  if (text.length <= MAX_TEXT) return { text };

  if (text.startsWith('{')) {
    const shortened = shortenJson(text);
    if (shortened) return shortened;
  } else if (text.startsWith('<')) {
    const shortened = shortenXml(text);
    if (shortened) return shortened;
  } else return shortenLines(text);
  throw new AttachmentError(
    'That file is too large to read here. Export a shorter list and add that instead.',
  );
}

/* Pictures ------------------------------------------------------------------------------------ */

export type ImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/heic' | 'image/heif';

export interface DecodedImage {
  width: number;
  height: number;
  /** A JPEG of this size, or null when the device cannot draw it. */
  jpeg(width: number, height: number, quality: number): Promise<Blob | null>;
  close(): void;
}

export interface ImageCodec {
  /** Null when this browser cannot decode the file (HEIC in most). */
  open(file: Blob): Promise<DecodedImage | null>;
}

export const browserCodec: ImageCodec = {
  async open(file) {
    if (typeof createImageBitmap !== 'function') return null;
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      return null;
    }
    return {
      width: bitmap.width,
      height: bitmap.height,
      close: () => bitmap.close(),
      jpeg(width, height, quality) {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        if (!context) return Promise.resolve(null);
        // JPEG has no transparency: without this, see-through screenshots turn black
        context.fillStyle = '#fff';
        context.fillRect(0, 0, width, height);
        context.imageSmoothingQuality = 'high';
        context.drawImage(bitmap, 0, 0, width, height);
        return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      },
    };
  },
};

/** What the first bytes say the file is. */
function sniff(bytes: Uint8Array): ImageMimeType | 'application/pdf' | null {
  const ascii = String.fromCharCode(...bytes.subarray(0, 16));
  if (ascii.startsWith('\u0089PNG')) return 'image/png';
  if (ascii.startsWith('\u00ff\u00d8\u00ff')) return 'image/jpeg';
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return 'image/webp';
  if (/^ftyp(?:heic|heix|hevc|hevx)/.test(ascii.slice(4, 12))) return 'image/heic';
  if (/^ftyp(?:mif1|msf1|heif)/.test(ascii.slice(4, 12))) return 'image/heif';
  if (ascii.startsWith('%PDF')) return 'application/pdf';
  return null;
}

/** Pixel size from the header of a PNG or JPEG, without decoding the picture. */
function headerSize(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const type = sniff(bytes);
  if (type === 'image/png' && bytes.length >= 24) {
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (type !== 'image/jpeg') return null;
  let at = 2;
  while (at + 9 < bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1] ?? 0;
    // start-of-frame markers carry the size; C4, C8 and CC do not
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
    }
    at += 2 + view.getUint16(at + 2);
  }
  return null;
}

export interface PreparedImage {
  imageBase64: string;
  mimeType: ImageMimeType;
  fileName: string;
}

async function base64Of(blob: Blob): Promise<string> {
  const url = await readAs(blob, 'dataUrl');
  return url.slice(url.indexOf(',') + 1);
}

async function reencode(image: DecodedImage): Promise<Blob | null> {
  let edge = Math.min(MAX_EDGE, Math.max(image.width, image.height));
  for (let attempt = 0; attempt < 6; attempt++) {
    const scale = edge / Math.max(image.width, image.height);
    const blob = await image.jpeg(
      Math.max(1, Math.round(image.width * scale)),
      Math.max(1, Math.round(image.height * scale)),
      attempt === 0 ? 0.85 : 0.75,
    );
    if (!blob) return null;
    if (blob.size <= MAX_ATTACHMENT_BYTES) return blob;
    edge = Math.round(edge * 0.75);
  }
  return null;
}

/**
 * The picture as the server takes it: as it is when small enough, else scaled down and re-encoded.
 */
export async function prepareImage(file: File, codec: ImageCodec = browserCodec): Promise<PreparedImage> {
  if (file.size === 0) throw new AttachmentError('That picture is empty.');
  if (file.size > MAX_SOURCE_BYTES) {
    throw new AttachmentError('That picture is larger than 40 MB. Send a screenshot of it instead.');
  }
  const head = new Uint8Array(await readAs(file.slice(0, 256 * 1024), 'buffer'));
  const type = sniff(head);
  const size = headerSize(head);
  if (size && size.width * size.height > MAX_PIXELS) {
    throw new AttachmentError('That picture is too large to open here. Send a screenshot of it instead.');
  }
  const sendable = type && type !== 'application/pdf' ? type : null;
  const fileName = file.name.slice(0, 200) || 'picture';

  const finish = async (blob: Blob, mimeType: ImageMimeType): Promise<PreparedImage> => {
    const imageBase64 = await base64Of(blob);
    if (imageBase64.length > MAX_BASE64) throw new AttachmentError('That picture is too large to send.');
    return { imageBase64, mimeType, fileName };
  };

  const image = await codec.open(file);
  if (!image) {
    // Most browsers cannot open HEIC: the model can, so a small one goes as it is.
    if (sendable && file.size <= MAX_ATTACHMENT_BYTES) return finish(file, sendable);
    throw new AttachmentError(
      sendable === 'image/heic' || sendable === 'image/heif'
        ? 'This browser cannot shrink that HEIC photo, and it is over 3 MB. Send a screenshot of it instead.'
        : 'That picture could not be opened. Try a PNG or JPEG, or take a screenshot of it.',
    );
  }
  try {
    const small = Math.max(image.width, image.height) <= MAX_EDGE && file.size <= MAX_ATTACHMENT_BYTES;
    if (small && sendable) return await finish(file, sendable);
    const blob = await reencode(image);
    if (blob) return await finish(blob, 'image/jpeg');
    if (sendable && file.size <= MAX_ATTACHMENT_BYTES) return await finish(file, sendable);
    throw new AttachmentError('That picture could not be made small enough to send.');
  } finally {
    image.close();
  }
}

/** A PDF confirmation as it is; it cannot be shrunk. */
export async function preparePdf(file: File): Promise<{ imageBase64: string; mimeType: 'application/pdf' }> {
  if (file.size > MAX_ATTACHMENT_BYTES) {
    throw new AttachmentError(
      'That PDF is over 3 MB. Send a screenshot of the page with the times, or paste its text.',
    );
  }
  const head = new Uint8Array(await readAs(file.slice(0, 16), 'buffer'));
  if (sniff(head) !== 'application/pdf') throw new AttachmentError('That file is not a PDF.');
  return { imageBase64: await base64Of(file), mimeType: 'application/pdf' };
}
