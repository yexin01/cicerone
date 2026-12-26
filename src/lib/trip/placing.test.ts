import { describe, expect, it } from 'vitest';
import type { Activity, DayPlan } from '../../../shared/schemas.ts';
import { sampleActivity } from '../../test/msw/fixtures.ts';
import { slotOnDay } from './placing.ts';

const stop = (id: string, time: string, changes: Partial<Activity> = {}) =>
  sampleActivity({ id, title: id, time, type: 'culture', durationMinutes: 60, ...changes });

const day = (...activities: Activity[]): DayPlan => ({ dayNumber: 2, date: '2026-05-05', activities });

const full = day(
  stop('museum', '10:00'),
  stop('lunch', '12:30', { type: 'food' }),
  stop('park', '14:30'),
  stop('dinner', '20:00', { type: 'food', durationMinutes: 90 }),
);

describe('the place of a stop that comes from another day', () => {
  it('is not behind dinner for a sight, whatever the hour it had', () => {
    for (const time of ['09:00', '15:00', '21:30']) {
      expect(slotOnDay(full, stop('gallery', time), { dayEnd: '22:00' })).toBeLessThan(4);
    }
  });

  it('is where the hour belongs for what has one', () => {
    expect(slotOnDay(full, stop('lunch2', '13:00', { type: 'food' }))).toBe(2);
    expect(slotOnDay(full, stop('bar', '22:30', { type: 'nightlife' }))).toBe(4);
    expect(slotOnDay(full, stop('call', '15:45', { type: 'blocked' }))).toBe(3);
    expect(slotOnDay(full, stop('sunset', '18:30', { type: 'nature', tags: ['evening'] }))).toBe(3);
    expect(slotOnDay(full, stop('concert', '21:45', { tags: ['evening'] }))).toBe(4);
    expect(slotOnDay(full, stop('tour', '09:00', { isLocked: true }))).toBe(0);
  });

  it('is ahead of the stops after midnight', () => {
    const night = day(...full.activities, stop('club', '00:30', { type: 'nightlife' }));
    expect(slotOnDay(night, stop('gallery', '15:00'))).toBeLessThan(5);
  });

  it('is the only one on an empty day', () => {
    expect(slotOnDay(day(), stop('gallery', '15:00'))).toBe(0);
  });
});
