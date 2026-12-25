import { describe, expect, it } from 'vitest';
import type { OpeningHours } from '../schemas.ts';
import {
  checkOpen,
  describeHoursForDate,
  isAlwaysOpen,
  nextOpeningOnDate,
  openIntervalsForDate,
} from './hours.ts';

// 2026-05-03 is a Sunday, so 05-04 is Monday, 05-09 Saturday.
const SUNDAY = '2026-05-03';
const MONDAY = '2026-05-04';
const TUESDAY = '2026-05-05';
const SATURDAY = '2026-05-09';

type Span = [openDay: number, openTime: string, closeDay: number, closeTime: string];

function hours(...spans: Span[]): OpeningHours {
  const point = (day: number, time: string) => ({
    day,
    hour: Number(time.slice(0, 2)),
    minute: Number(time.slice(3)),
  });
  return { periods: spans.map(([d1, t1, d2, t2]) => ({ open: point(d1, t1), close: point(d2, t2) })) };
}

const museum = hours([2, '09:00', 2, '18:00'], [3, '09:00', 3, '18:00']);
const lunchBreak = hours([1, '09:00', 1, '13:00'], [1, '15:00', 1, '19:00']);
const bar = hours([1, '18:00', 2, '02:00'], [6, '20:00', 0, '03:00']);
const alwaysOpen: OpeningHours = { periods: [{ open: { day: 0, hour: 0, minute: 0 } }] };

describe('intervals', () => {
  it('lists each opening of the day, sorted', () => {
    expect(openIntervalsForDate(lunchBreak, MONDAY)).toEqual([
      { startMin: 540, endMin: 780 },
      { startMin: 900, endMin: 1140 },
    ]);
    expect(openIntervalsForDate(lunchBreak, TUESDAY)).toEqual([]);
  });

  it('clips at midnight and carries the tail to the next day', () => {
    expect(openIntervalsForDate(bar, MONDAY)).toEqual([{ startMin: 1080, endMin: 1440 }]);
    expect(openIntervalsForDate(bar, TUESDAY)).toEqual([{ startMin: 0, endMin: 120 }]);
  });

  it('wraps the week from Saturday night into Sunday', () => {
    expect(openIntervalsForDate(bar, SATURDAY)).toEqual([{ startMin: 1200, endMin: 1440 }]);
    expect(openIntervalsForDate(bar, SUNDAY)).toEqual([{ startMin: 0, endMin: 180 }]);
  });

  it('knows always-open places', () => {
    expect(isAlwaysOpen(alwaysOpen)).toBe(true);
    expect(isAlwaysOpen(museum)).toBe(false);
    expect(openIntervalsForDate(alwaysOpen, TUESDAY)).toEqual([{ startMin: 0, endMin: 1440 }]);
  });

  it('merges back-to-back periods into one', () => {
    const roundTheClock = hours([1, '00:00', 1, '12:00'], [1, '12:00', 2, '00:00']);
    expect(openIntervalsForDate(roundTheClock, MONDAY)).toEqual([{ startMin: 0, endMin: 1440 }]);
  });
});

describe('checkOpen', () => {
  it('is unknown without hours and closed with an empty week', () => {
    expect(checkOpen(undefined, MONDAY, 600, 60)).toEqual({ status: 'unknown' });
    expect(checkOpen({ periods: [] }, MONDAY, 600, 60).status).toBe('closed');
  });

  it('accepts visits that fit, including ending exactly at closing', () => {
    expect(checkOpen(museum, TUESDAY, 540, 540)).toEqual({
      status: 'open',
      opensAtMin: 540,
      closesAtMin: 1080,
    });
  });

  it('reports partial when the place closes mid-visit', () => {
    expect(checkOpen(museum, TUESDAY, 1020, 90)).toMatchObject({ status: 'partial', closesAtMin: 1080 });
    expect(checkOpen(lunchBreak, MONDAY, 720, 240)).toMatchObject({ status: 'partial', closesAtMin: 780 });
  });

  it('says when a closed place opens or closed', () => {
    expect(checkOpen(museum, TUESDAY, 480, 60)).toEqual({ status: 'closed', opensAtMin: 540 });
    expect(checkOpen(lunchBreak, MONDAY, 800, 30)).toEqual({
      status: 'closed',
      opensAtMin: 900,
      closesAtMin: 780,
    });
    expect(checkOpen(museum, TUESDAY, 1080, 30)).toEqual({ status: 'closed', closesAtMin: 1080 });
    expect(checkOpen(museum, MONDAY, 600, 60)).toEqual({ status: 'closed' });
  });

  it('follows openings past midnight', () => {
    expect(checkOpen(bar, MONDAY, 1380, 120)).toMatchObject({ status: 'open', closesAtMin: 1560 });
    expect(checkOpen(bar, MONDAY, 1380, 240)).toMatchObject({ status: 'partial', closesAtMin: 1560 });
    expect(checkOpen(bar, TUESDAY, 60, 30).status).toBe('open');
    expect(checkOpen(bar, SATURDAY, 1400, 200).status).toBe('open');
  });

  it('is simply open around the clock', () => {
    expect(checkOpen(alwaysOpen, MONDAY, 1400, 600)).toEqual({ status: 'open' });
  });
});

describe('describeHoursForDate', () => {
  it('writes the openings of the day', () => {
    expect(describeHoursForDate(lunchBreak, MONDAY)).toBe('09:00-13:00, 15:00-19:00');
    expect(describeHoursForDate(lunchBreak, TUESDAY)).toBe('Closed');
    expect(describeHoursForDate(alwaysOpen, TUESDAY)).toBe('Open 24 hours');
    expect(describeHoursForDate(undefined, TUESDAY)).toBe('Hours unknown');
  });

  it('keeps overnight openings on the day they start', () => {
    expect(describeHoursForDate(bar, MONDAY)).toBe('18:00-02:00');
    expect(describeHoursForDate(bar, TUESDAY)).toBe('Closed');
    expect(describeHoursForDate(hours([1, '22:00', 2, '09:00']), TUESDAY)).toBe('00:00-09:00');
  });

  it('formats clock times for a locale', () => {
    expect(describeHoursForDate(museum, TUESDAY, 'en-US')).toMatch(/^9:00\sAM-6:00\sPM$/);
  });
});

describe('nextOpeningOnDate', () => {
  it('returns the next moment the doors are open', () => {
    expect(nextOpeningOnDate(lunchBreak, MONDAY, 0)).toBe(540);
    expect(nextOpeningOnDate(lunchBreak, MONDAY, 600)).toBe(600);
    expect(nextOpeningOnDate(lunchBreak, MONDAY, 780)).toBe(900);
    expect(nextOpeningOnDate(lunchBreak, MONDAY, 1140)).toBeNull();
    expect(nextOpeningOnDate(lunchBreak, TUESDAY, 0)).toBeNull();
  });
});
