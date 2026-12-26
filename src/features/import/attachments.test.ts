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

  it('keeps the text of a long screenshot readable', async () => {
    const long = codec(1080, 6400, () => 500_000);
    expect(await prepareImage(png(1080, 6400), long)).toMatchObject({ mimeType: 'image/png' });
    expect(long.jpeg).not.toHaveBeenCalled();
    const wide = codec(1440, 9600, () => 500_000);
    await prepareImage(png(1440, 9600), wide);
    expect(wide.jpeg).toHaveBeenCalledWith(1080, 7200, 0.85);
    // longer than a phone can draw
    const endless = codec(1080, 27_000, () => 500_000);
    await prepareImage(png(1080, 27_000), endless);
    expect(endless.jpeg).toHaveBeenCalledWith(320, 8000, 0.85);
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
    expect(kind('takeout-20260301.zip', 'application/x-zip-compressed')).toBe('zip');
    expect(kind('a.pdf')).toBe('pdf');
    expect(kind('photo.heic')).toBe('image');
    expect(kind('movie.mp4', 'video/mp4')).toBe('unsupported');
  });

  it('keeps the entries of an oversized export that are closest to the trip, and says so', async () => {
    const rome = { lat: 41.9, lng: 12.5 };
    const feature = (i: number) => ({
      type: 'Feature',
      // the last hundred are in Rome
      geometry: { type: 'Point', coordinates: i >= 900 ? [12.5, 41.9] : [139.7, 35.6 + i / 1e4] },
      properties: { name: `Place ${i}`, description: 'x'.repeat(300) },
    });
    const json = JSON.stringify({
      type: 'FeatureCollection',
      features: Array.from({ length: 1000 }, (_, i) => feature(i)),
    });
    const read = async (near?: typeof rome) => {
      const { text, notice } = await readTextFile(new File([json], 'saved.json'), near);
      expect(text.length).toBeLessThanOrEqual(MAX_TEXT);
      const { type, features } = JSON.parse(text) as { type: string; features: ReturnType<typeof feature>[] };
      expect(type).toBe('FeatureCollection');
      return { names: features.map(({ properties }) => properties.name), notice };
    };
    const { names, notice } = await read(rome);
    expect(names).toHaveLength(300);
    expect(names.slice(-100)).toEqual(Array.from({ length: 100 }, (_, i) => `Place ${900 + i}`));
    expect(notice).toBe(
      'This file is large, so only the 300 of its 1000 places closest to your trip were read.',
    );
    const first = await read();
    expect(first.names.at(-1)).toBe('Place 299');
    expect(first.notice).toBe('This file is large, so only the first 300 of its 1000 places were read.');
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

  it('is not misled by a quote nobody closes', async () => {
    const lines = Array.from({ length: 30_000 }, (_, i) => `a bar in street ${i}`);
    const { text } = await readTextFile(new File([`the 5" pizza\n${lines.join('\n')}`], 'notes.txt'));
    expect(text.length).toBeGreaterThan(MAX_TEXT - 100);
    expect(text).toMatch(/street \d+$/);
  });

  describe('an oversized KML', () => {
    const mark = (i: number) =>
      `<Placemark><name>Place ${i}</name><Point><coordinates>12,${41 + i / 1000}</coordinates></Point></Placemark>`;
    const path = `<Placemark><name>Walk</name><LineString><coordinates>${'12,41 '.repeat(9000)}</coordinates></LineString></Placemark>`;
    const kml = (count: number) =>
      new File(
        [
          `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><Style id="s">${'<x/>'.repeat(60_000)}</Style>${path}${Array.from({ length: count }, (_, i) => mark(i)).join('')}</Document></kml>`,
        ],
        'map.kml',
      );

    it('loses its styles and drawings first, which nobody has to be told', async () => {
      const { text, notice } = await readTextFile(kml(200));
      expect(text.length).toBeLessThanOrEqual(MAX_TEXT);
      expect(text).not.toContain('Walk');
      expect(text.match(/<Placemark/g)).toHaveLength(200);
      expect(notice).toBeUndefined();
    });

    it('keeps the places closest to the trip', async () => {
      const { text, notice } = await readTextFile(kml(400), { lat: 42, lng: 12 });
      expect(text).not.toContain('>Place 99<');
      expect(text).toContain('>Place 100<');
      expect(text).toContain('>Place 399<');
      expect(notice).toContain('only the 300 of its 400 places closest to your trip');
    });
  });

  it('reads a list that Excel saved in the old Windows encoding', async () => {
    const bytes = Uint8Array.from('Name\nCafé de Flore\nMünster', (c) => c.charCodeAt(0));
    expect((await readTextFile(new File([bytes], 'list.csv'))).text).toBe('Name\nCafé de Flore\nMünster');
    // one broken character in a file that is fine otherwise
    const cut = new File(['Café, Münster ', Uint8Array.of(0xc3)], 'cut.csv');
    expect((await readTextFile(cut)).text).toBe('Café, Münster \uFFFD');
  });

  it('refuses what has no text in it', async () => {
    await expect(readTextFile(new File([''], 'a.txt'))).rejects.toThrow('empty');
    await expect(readTextFile(new File(['PK\u0003\u0004\u0000\u0000'], 'a.txt'))).rejects.toThrow('not text');
  });
});
