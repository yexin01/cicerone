import { describe, expect, it } from 'vitest';
import { instantOf, minutesUntil, tripClock, wallTime, zoneDifference } from './clock.ts';

describe('the trip’s clock', () => {
  it('reads date and time where the trip is, not where the device is', () => {
    const clock = tripClock('Asia/Tokyo', new Date('2027-05-03T20:30:00Z'), 'America/New_York');
    expect(clock).toMatchObject({ date: '2027-05-04', time: '05:30', minutes: 330, zoneKnown: true });
  });

  it('falls back to the device’s zone, and says so, when the trip names none', () => {
    const clock = tripClock('Nowhere/Land', new Date('2027-05-03T20:30:00Z'), 'Europe/Rome');
    expect(clock).toMatchObject({ zone: 'Europe/Rome', time: '22:30', zoneKnown: false });
  });

  it('counts real minutes across a daylight-saving change', () => {
    // Rome skips 02:00 to 03:00 on 28 March 2027: from 01:30 to 09:00 is six and a half hours.
    const now = new Date('2027-03-28T00:30:00Z');
    expect(wallTime(now, 'Europe/Rome')).toBe('01:30');
    expect(minutesUntil('2027-03-28', 9 * 60, 'Europe/Rome', now)).toBe(390);
  });

  it('places a time past 24:00 on the next morning', () => {
    expect(instantOf('2027-05-03', 24 * 60 + 30, 'Europe/Rome').toISOString()).toBe(
      '2027-05-03T22:30:00.000Z',
    );
  });

  it('says how far ahead the destination is, across the date line too', () => {
    const at = new Date('2027-01-15T12:00:00Z');
    expect(zoneDifference('Asia/Tokyo', 'America/Los_Angeles', at)).toBe(17 * 60);
    expect(zoneDifference('Europe/Rome', 'Europe/London', at)).toBe(60);
  });
});
