import { describe, expect, it } from 'vitest';
import type { WishlistItem } from '../../../shared/schemas.ts';
import { createMemoryStorage, type StorageLike } from '../../lib/stores/persistence.ts';
import { createInboxStore, INBOX_STORAGE_KEY, itemForStorage, MAX_KEPT } from './inbox.ts';

const item = (overrides: Partial<WishlistItem> = {}): WishlistItem => ({
  id: 'imp-1',
  content: 'https://blog.example/rome',
  type: 'url',
  createdAt: new Date().toISOString(),
  source: { title: 'Rome', url: 'https://blog.example/rome', thumbnailUrl: 'javascript:alert(1)' },
  places: [
    {
      name: 'Da Enzo',
      note: 'Carbonara',
      place: {
        provider: 'google',
        id: 'ChIJ123',
        name: 'Trattoria Da Enzo al 29 (Google)',
        address: 'Via dei Vascellari 29 (Google)',
        location: { lat: 41.888, lng: 12.477 },
        rating: 4.6,
        blurb: 'Google words',
      },
    },
    {
      name: 'Orange Garden',
      place: {
        provider: 'osm',
        id: 'osm:way/1',
        name: 'Giardino degli Aranci',
        address: 'Piazza Pietro d’Illiria',
        location: { lat: 41.885, lng: 12.479 },
        photo: { url: 'https://commons.example/x.jpg' },
      },
    },
  ],
  ...overrides,
});

const stored = (storage: StorageLike) => storage.getItem(INBOX_STORAGE_KEY) ?? '';

describe('the saved-for-later inbox', () => {
  it('never writes a Google name, address or rating, only the source’s words and the id', () => {
    const storage = createMemoryStorage();
    createInboxStore(storage).getState().keep(item());
    const raw = stored(storage);
    expect(raw).not.toContain('(Google)');
    expect(raw).not.toContain('Google words');
    expect(raw).not.toContain('4.6');
    expect(raw).not.toContain('javascript:');
    const [google, open] = createInboxStore(storage).getState().items[0]?.places ?? [];
    expect(google?.place).toEqual({
      provider: 'google',
      id: 'ChIJ123',
      name: 'Da Enzo',
      location: { lat: 41.888, lng: 12.477 },
    });
    expect(open?.place).toEqual({
      provider: 'osm',
      id: 'osm:way/1',
      name: 'Giardino degli Aranci',
      address: 'Piazza Pietro d’Illiria',
      location: { lat: 41.885, lng: 12.479 },
    });
  });

  it('drops Google coordinates once they are older than thirty days', () => {
    const old = itemForStorage(item({ createdAt: '2025-01-01T00:00:00.000Z' }), '2025-03-01T00:00:00.000Z');
    expect(old.places?.[0]?.place).not.toHaveProperty('location');
    expect(old.places?.[1]?.place).toHaveProperty('location');
  });

  it('cuts long content', () => {
    expect(itemForStorage(item({ content: 'x'.repeat(9000) })).content).toHaveLength(2000);
  });

  it('removes with a way back', () => {
    const store = createInboxStore(createMemoryStorage());
    store.getState().keep(item({ id: 'a' }));
    store.getState().keep(item({ id: 'b' }));
    const removed = store.getState().remove('a');
    expect(store.getState().items.map((entry) => entry.id)).toEqual(['b']);
    removed?.restore();
    expect(store.getState().items.map((entry) => entry.id)).toEqual(['b', 'a']);
  });

  it('does not lose what another tab added', () => {
    const storage = createMemoryStorage();
    const one = createInboxStore(storage);
    const two = createInboxStore(storage);
    one.getState().keep(item({ id: 'a' }));
    two.getState().keep(item({ id: 'b' }));
    expect(
      createInboxStore(storage)
        .getState()
        .items.map((entry) => entry.id),
    ).toEqual(['b', 'a']);
  });

  it('keeps entries it cannot read, and sets a damaged file aside', () => {
    const storage = createMemoryStorage({
      [INBOX_STORAGE_KEY]: JSON.stringify({ version: 1, items: [{ shape: 'from the future' }] }),
    });
    createInboxStore(storage).getState().keep(item());
    expect(stored(storage)).toContain('from the future');

    const damaged = createMemoryStorage({ [INBOX_STORAGE_KEY]: '{not json' });
    createInboxStore(damaged).getState().keep(item());
    expect(damaged.getItem(`${INBOX_STORAGE_KEY}.corrupt`)).toBe('{not json');
  });

  it('says when nothing could be written, without claiming to have saved', () => {
    const full: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
      removeItem: () => {},
    };
    const store = createInboxStore(full);
    expect(store.getState().keep(item())).toBe('not_saved');
    expect(store.getState().items).toEqual([]);
    expect(createInboxStore(null).getState().keep(item())).toBe('session_only');
  });

  it('stops at its limit instead of dropping the oldest', () => {
    const store = createInboxStore(createMemoryStorage());
    for (let i = 0; i < MAX_KEPT; i++) store.getState().keep(item({ id: `n${i}`, places: [] }));
    expect(store.getState().keep(item({ id: 'one-too-many' }))).toBe('full');
    expect(store.getState().items).toHaveLength(MAX_KEPT);
  });
});
