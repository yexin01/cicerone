import { describe, expect, it } from 'vitest';
import type { NewActivity } from '../../../shared/ops.ts';
import { sampleActivity, sampleItinerary } from '../../test/msw/fixtures.ts';
import { slotFor } from './placing.ts';

const at = (lat: number) => ({ lat, lng: 12.5 });
const stop = (id: string, time: string, lat: number) =>
  sampleActivity({ id, title: id, time, type: 'culture', durationMinutes: 120, coordinates: at(lat) });

describe('the place of a new stop on a day', () => {
  const day = {
    dayNumber: 1,
    date: '2026-05-04',
    activities: [
      stop('museum', '09:00', 41.9),
      stop('market', '14:00', 41.91),
      stop('church', '16:15', 41.93),
    ],
  };
  // next to the church
  const gallery: NewActivity = {
    title: 'Gallery',
    type: 'culture',
    durationMinutes: 90,
    coordinates: at(41.931),
  };
  const on = (dayEnd: string, added = gallery) =>
    slotFor({ ...sampleItinerary(), days: [day], preferences: { dayEnd } }, day, added);

  it('is the shortest way round, unless that is after the hour the traveler wants to be done', () => {
    expect(on('22:00')).toBe(3);
    expect(on('18:30')).toBeLessThan(3);
  });

  it('is where its time belongs when it has one', () => {
    expect(on('22:00', { ...gallery, time: '12:00' })).toBe(1);
  });
});
