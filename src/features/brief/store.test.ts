import { beforeEach, describe, expect, it } from 'vitest';
import { BRIEF_STORAGE_KEY, resetBriefStore, useBriefStore } from './store.ts';

beforeEach(() => {
  localStorage.clear();
  resetBriefStore();
});

const store = () => useBriefStore.getState();
const items = (tripId = 'trip') => store().trips[tripId]?.items ?? [];
const list = (tripId = 'trip') => items(tripId).map((item) => item.text);
const find = (text: string) => items().find((item) => item.text === text)!.id;

describe('suggestions for the packing list', () => {
  it.each([
    ['Comfortable walking shoes', 'Walking shoes'],
    ['Comfortable walking shoes', 'Sturdy shoes for cobblestones'],
    ['Reusable water bottle', 'Refillable water bottle'],
    ['Travel umbrella', 'Compact umbrella, in case it rains'],
    ['Plug adapter (type C or F)', 'Travel adapter for type F and L sockets'],
    ['Light layers', 'Light layers for cool evenings'],
    ['Umbrella', 'umbrellas'],
    ['Chaussures de marche confortables', 'Chaussures de marche'],
    ['歩きやすい靴', '歩きやすい靴'],
  ])('sees that "%s" already covers "%s"', (first, again) => {
    store().offer('trip', 'may', [first]);
    store().offer('trip', 'may', [again]);
    expect(list()).toEqual([first]);
  });

  it.each([
    ['Light jacket', 'Rain jacket'],
    ['Light jacket', 'Warm jacket'],
    ['Jacket', 'Waterproof jacket'],
    ['Sun hat', 'Warm hat'],
    ['Comfortable shoes', 'Comfortable clothes'],
    ['Chaussures confortables', 'Vêtements confortables'],
    ['Power bank', 'Power adapter'],
    ['雨傘', '雨具'],
  ])('sees that "%s" is not "%s"', (first, other) => {
    store().offer('trip', 'may', [first]);
    store().offer('trip', 'may', [other]);
    expect(list()).toEqual([first, other]);
  });

  it('stays short when the same advice is written in other words every day', () => {
    const shoes = [
      'Comfortable walking shoes',
      'Sturdy walking shoes',
      'Walking shoes',
      'Good walking shoes',
    ];
    const water = [
      'Refillable water bottle',
      'Reusable water bottle',
      'Water bottle',
      'Water bottle to refill',
    ];
    const cream = ['Sunscreen', 'High-SPF sunscreen', 'Sunscreen (SPF 50)', 'Travel sunscreen'];
    for (let day = 0; day < 60; day++) {
      store().offer('trip', 'may', [shoes[day % 4]!, water[(day + 1) % 4]!, cream[(day + 2) % 4]!]);
    }
    expect(list()).toHaveLength(3);
  });

  it('do not come back in other words once removed', () => {
    store().offer('trip', 'may', ['Travel adapter', 'Sunscreen']);
    store().removeItem('trip', find('Travel adapter'));
    store().offer('trip', 'may', ['Plug adapter', 'Sunscreen']);
    expect(list()).toEqual(['Sunscreen']);
    // nor when the trip moves by a day
    store().offer('trip', 'june', ['Power plug adapter', 'Sunscreen']);
    expect(list()).toEqual(['Sunscreen']);
  });

  it('make way for others when the trip moves to another season, except what the traveler made theirs', () => {
    store().offer('trip', 'july', ['Swimsuit', 'Sunscreen', 'Sandals', 'Passport', 'Linen shirt']);
    store().setPacked('trip', find('Passport'), true);
    store().renameItem('trip', find('Linen shirt'), 'The blue linen shirt');
    store().addItem('trip', 'Camera');
    store().removeItem('trip', find('Sandals'));
    store().addItem('trip', 'Sandals');

    store().offer('trip', 'january', ['Warm coat', 'Gloves', 'Copies of your passport']);
    expect(list()).toEqual(['Passport', 'The blue linen shirt', 'Camera', 'Sandals', 'Warm coat', 'Gloves']);
    expect(items()[0]!.packed).toBe(true);

    // and back again: what went may return
    store().offer('trip', 'july', ['Swimsuit', 'Sunscreen']);
    expect(list()).toEqual([
      'Passport',
      'The blue linen shirt',
      'Camera',
      'Sandals',
      'Swimsuit',
      'Sunscreen',
    ]);
  });

  it('are added to a list from before the app knew which dates they were for', () => {
    localStorage.setItem(
      BRIEF_STORAGE_KEY,
      JSON.stringify({
        trips: {
          trip: {
            items: [{ id: 'a', text: 'Umbrella', packed: false }],
            offered: ['Umbrella'],
            updatedAt: 1,
          },
        },
      }),
    );
    resetBriefStore();
    store().offer('trip', 'may', ['Umbrella', 'Sunscreen']);
    expect(list()).toEqual(['Umbrella', 'Sunscreen']);
  });
});

describe('what is kept on the device', () => {
  const brief = { destination: 'Florence', summary: 'A walkable city.', sources: [] };

  it('keeps every packing list, and the briefs of the last twelve trips', () => {
    for (let n = 0; n < 40; n++) {
      const at = new Date(Date.UTC(2026, 3, 1, 0, n)).toISOString();
      store().keep(`trip-${n}`, { signature: 's' }, { brief }, at);
      store().addItem(`trip-${n}`, `Ticket ${n}`);
    }
    resetBriefStore();
    const { trips } = store();
    for (let n = 0; n < 40; n++) expect(list(`trip-${n}`)).toEqual([`Ticket ${n}`]);
    expect(Object.values(trips).filter((entry) => entry.saved)).toHaveLength(12);
  });

  it('lets go of the oldest trips that have nothing but a brief', () => {
    for (let n = 0; n < 40; n++) store().keep(`trip-${n}`, { signature: 's' }, { brief }, `at ${n}`);
    expect(Object.keys(store().trips)).toHaveLength(12);
  });
});
