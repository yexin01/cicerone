import { describe, expect, it, vi } from 'vitest';
import {
  attachmentKind,
  MAX_ATTACHMENT_BYTES,
  prepareImage,
  preparePdf,
  readTextFile,
  type ImageCodec,
} from './attachments.ts';
import { MAX_TEXT } from './detect.ts';

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** A PNG header that states its size, padded to `bytes`. */
function png(width: number, height: number, bytes = 64): File {
  const data = new Uint8Array(bytes);
  data.set(PNG);
  new DataView(data.buffer).setUint32(16, width);
  new DataView(data.buffer).setUint32(20, height);
  return new File([data], 'shot.png', { type: 'image/png' });
}

const heic = (bytes: number) => {
  const data = new Uint8Array(bytes);
  data.set([0, 0, 0, 24, ...'ftypheic'.split('').map((c) => c.charCodeAt(0))]);
  return new File([data], 'IMG_1.HEIC', { type: 'image/heic' });
};

/** Stands in for the canvas: an encoded picture is as large as `size` says for its dimensions. */
function codec(width: number, height: number, size: (w: number, h: number, q: number) => number) {
  const jpeg = vi.fn((w: number, h: number, q: number) =>
    Promise.resolve(new Blob([new Uint8Array(size(w, h, q))], { type: 'image/jpeg' })),
  );
  const close = vi.fn();
  const open = vi.fn(() => Promise.resolve({ width, height, jpeg, close }));
  return { open, jpeg, close } satisfies ImageCodec & Record<string, unknown>;
}

const decodedBytes = (base64: string) => (base64.length * 3) / 4;

describe('prepareImage', () => {
  it('sends a small picture as it is', async () => {
    const fake = codec(800, 600, () => 10);
    const prepared = await prepareImage(png(800, 600), fake);
    expect(prepared).toMatchObject({ mimeType: 'image/png', fileName: 'shot.png' });
    expect(fake.jpeg).not.toHaveBeenCalled();
    expect(fake.close).toHaveBeenCalled();
  });

  it('scales a large photo to 2000 pixels on its long side', async () => {
    const fake = codec(6000, 4000, () => 500_000);
    const prepared = await prepareImage(png(6000, 4000, 5_000_000), fake);
    expect(fake.jpeg).toHaveBeenCalledWith(2000, 1333, 0.85);
    expect(prepared.mimeType).toBe('image/jpeg');
  });

  it('keeps shrinking until it is under the limit', async () => {
    const fake = codec(3000, 3000, (w) => w * 2000);
    const prepared = await prepareImage(png(3000, 3000, 4_000_000), fake);
    expect(fake.jpeg.mock.calls.length).toBeGreaterThan(1);
    expect(decodedBytes(prepared.imageBase64)).toBeLessThanOrEqual(MAX_ATTACHMENT_BYTES);
    expect(prepared.imageBase64.length).toBeLessThanOrEqual(4_200_000);
  });

  it('never decodes a picture that would freeze the page', async () => {
    const fake = codec(1, 1, () => 1);
    await expect(prepareImage(png(40_000, 40_000), fake)).rejects.toThrow('too large to open');
    await expect(prepareImage(png(10, 10, 41 * 1024 * 1024), fake)).rejects.toThrow('40 MB');
    expect(fake.open).not.toHaveBeenCalled();
  });

  it('sends a small HEIC the browser cannot open, and explains a large one', async () => {
    const cannot: ImageCodec = { open: () => Promise.resolve(null) };
    await expect(prepareImage(heic(2000), cannot)).resolves.toMatchObject({ mimeType: 'image/heic' });
    await expect(prepareImage(heic(4 * 1024 * 1024), cannot)).rejects.toThrow('HEIC');
    await expect(prepareImage(new File(['<svg/>'], 'a.png', { type: 'image/png' }), cannot)).rejects.toThrow(
      'could not be opened',
    );
  });
});

describe('preparePdf', () => {
  it('takes a real PDF under the limit only', async () => {
    const pdf = new File(['%PDF-1.7 ...'], 'booking.pdf', { type: 'application/pdf' });
    await expect(preparePdf(pdf)).resolves.toMatchObject({ mimeType: 'application/pdf' });
    await expect(preparePdf(new File(['hello'], 'x.pdf'))).rejects.toThrow('not a PDF');
    await expect(preparePdf(new File([new Uint8Array(4 * 1024 * 1024)], 'x.pdf'))).rejects.toThrow('3 MB');
  });
});

describe('text files', () => {
  it('sorts files by what they are', () => {
    const kind = (name: string, type = '') => attachmentKind({ name, type });
    expect(kind('places.KML')).toBe('places');
    expect(kind('saved.csv', 'text/csv')).toBe('places');
    expect(kind('map.kmz')).toBe('kmz');
    expect(kind('a.pdf')).toBe('pdf');
    expect(kind('photo.heic')).toBe('image');
    expect(kind('movie.mp4', 'video/mp4')).toBe('unsupported');
  });

  it('keeps the first entries of an oversized export, and says so', async () => {
    const feature = (i: number) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [12, 41] },
      properties: { name: `Place ${i}`, description: 'x'.repeat(500) },
    });
    const json = JSON.stringify({
      type: 'FeatureCollection',
      features: Array.from({ length: 1000 }, (_, i) => feature(i)),
    });
    const { text, notice } = await readTextFile(new File([json], 'saved.json'));
    expect(text.length).toBeLessThanOrEqual(MAX_TEXT);
    expect((JSON.parse(text) as { features: unknown[] }).features).toHaveLength(80);
    expect(notice).toBe('This file is large, so only its first 80 of 1000 entries were sent.');
  });

  it('keeps whole rows of an oversized list', async () => {
    const rows = Array.from(
      { length: 5000 },
      (_, i) => `"Place ${i}","a note\nover two lines",https://x.example/${i}`,
    );
    const { text } = await readTextFile(new File([`Title,Note,URL\n${rows.join('\n')}`], 'saved.csv'));
    expect(text.length).toBeLessThanOrEqual(MAX_TEXT);
    expect(text).toMatch(/https:\/\/x\.example\/\d+$/);
  });

  it('keeps the first placemarks of an oversized KML, without its styles', async () => {
    const mark = (i: number) =>
      `<Placemark><name>Place ${i}</name><Point><coordinates>12,41</coordinates></Point></Placemark>`;
    const kml = `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><Style id="s">${'<x/>'.repeat(60_000)}</Style>${Array.from({ length: 200 }, (_, i) => mark(i)).join('')}</Document></kml>`;
    const { text, notice } = await readTextFile(new File([kml], 'map.kml'));
    expect(text.length).toBeLessThanOrEqual(MAX_TEXT);
    expect(text).toContain('Place 79');
    expect(text).not.toContain('Place 80<');
    expect(notice).toContain('first 80 of 200');
  });

  it('refuses what has no text in it', async () => {
    await expect(readTextFile(new File([''], 'a.txt'))).rejects.toThrow('empty');
    await expect(readTextFile(new File(['PK\u0003\u0004\u0000\u0000'], 'a.txt'))).rejects.toThrow('not text');
  });
});
