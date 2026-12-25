import { describe, expect, it } from 'vitest';
import { sampleItinerary } from '../../test/msw/fixtures.ts';
import { verificationLabel } from './placeText.ts';

const stop = sampleItinerary().days[0]!.activities[0]!;

describe('verificationLabel', () => {
  it('calls a made-up demo place a sample, never verified', () => {
    const place = { provider: 'mock', id: 'mock:duomo' } as const;
    for (const verification of ['verified', 'ambiguous'] as const) {
      expect(verificationLabel({ ...stop, place, verification })).toEqual({
        text: 'Sample place',
        tone: 'neutral',
      });
    }
  });

  it('keeps the verdict for a place from a map', () => {
    const place = { provider: 'osm', id: 'node/1' } as const;
    expect(verificationLabel({ ...stop, place, verification: 'verified' })?.text).toBe('Verified');
  });
});
