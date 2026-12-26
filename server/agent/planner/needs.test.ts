import { describe, expect, it } from 'vitest';
import type { PlaceDetails, TravelPreferences } from '../../../shared/schemas.ts';
import { unsuitable } from './needs.ts';

const place = (known: Partial<PlaceDetails>): PlaceDetails => ({
  provider: 'osm',
  id: 'osm:node/1',
  name: 'Osteria Corvo',
  location: { lat: 41.9, lng: 12.48 },
  ...known,
});

describe('a place that does not work for the traveler', () => {
  const stairs = place({ accessibility: { wheelchairAccessibleEntrance: false } });
  const meat = place({ attributes: { servesVegetarianFood: false } });
  const cheese = place({ attributes: { servesVegetarianFood: true, servesVeganFood: false } });

  it.each<[string, TravelPreferences, 'food' | 'culture', PlaceDetails | null, string | undefined]>([
    [
      'steps, for a wheelchair',
      { mobility: 'wheelchair' },
      'culture',
      stairs,
      'no wheelchair-accessible entrance',
    ],
    ['steps, for a stroller', { mobility: 'stroller' }, 'culture', stairs, undefined],
    ['meat only, for vegetarians', { dietary: ['vegetarian'] }, 'food', meat, 'no vegetarian food'],
    ['meat only, for vegans', { dietary: ['vegan'] }, 'food', meat, 'no vegetarian food'],
    ['no vegan food, for vegans', { dietary: ['vegan'] }, 'food', cheese, 'no vegan food'],
    ['no vegan food, for vegetarians', { dietary: ['vegetarian'] }, 'food', cheese, undefined],
    ['a sight without food', { dietary: ['vegan'] }, 'culture', meat, undefined],
    ['nothing known', { mobility: 'wheelchair', dietary: ['vegan'] }, 'food', place({}), undefined],
    ['nothing read', { mobility: 'wheelchair', dietary: ['vegan'] }, 'food', null, undefined],
  ])('%s', (_what, preferences, type, details, reason) => {
    expect(unsuitable(preferences, type, details)).toBe(reason);
  });
});
