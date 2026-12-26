import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addDays,
  addMinutesToTime,
  dateRange,
  dayOfWeek,
  diffDays,
  formatDate,
  formatTime,
  isValidDate,
  normalizeTime,
  nowTimeInTimeZone,
  parseTime,
  roundUpMinutes,
  todayInTimeZone,
  tryParseTime,
  zonedDateTimeToUtc,
} from './time.ts';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('parseTime / formatTime', () => {
  it('round-trips every minute of the day', () => {
    for (let minute = 0; minute < 1440; minute++) expect(parseTime(formatTime(minute))).toBe(minute);
  });

  it('rejects anything that is not HH:MM', () => {
    for (const bad of ['24:00', '9:00', '12:60', '', 'noon', ' 09:00', '09:00 ']) {
      expect(() => parseTime(bad)).toThrow(RangeError);
      expect(tryParseTime(bad)).toBeNull();
    }
    expect(tryParseTime(undefined)).toBeNull();
    expect(tryParseTime(null)).toBeNull();
  });

  it('clamps to the day', () => {
    expect(formatTime(-30)).toBe('00:00');
    expect(formatTime(1440)).toBe('23:59');
    expect(formatTime(5000)).toBe('23:59');
    expect(formatTime(Number.NaN)).toBe('00:00');
    expect(addMinutesToTime('23:30', 45)).toBe('23:59');
    expect(addMinutesToTime('00:10', -30)).toBe('00:00');
    expect(addMinutesToTime('09:50', 25)).toBe('10:15');
  });
});

describe('normalizeTime', () => {
  it.each([
    ['9:00', '09:00'],
    ['09:00', '09:00'],
    ['09:00:00', '09:00'],
    ['9am', '09:00'],
    ['9 AM', '09:00'],
    ['9:30 PM', '21:30'],
    ['9:30 p.m.', '21:30'],
    ['12am', '00:00'],
    ['12pm', '12:00'],
    ['12:15 AM', '00:15'],
    ['21.30', '21:30'],
    ['2130', '21:30'],
    ['930', '09:30'],
    ['9h30', '09:30'],
    ['21h', '21:00'],
    ['noon', '12:00'],
    [' Midnight ', '00:00'],
    ['24:00', '00:00'],
  ])('reads %s as %s', (input, expected) => {
    expect(normalizeTime(input)).toBe(expected);
  });

  it.each(['', '9', '24:01', '25:00', '12:75', '13pm', '0am', 'soon', '9:00 - 11:00', '9999'])(
    'rejects %j',
    (input) => {
      expect(normalizeTime(input)).toBeNull();
    },
  );
});

describe('roundUpMinutes', () => {
  it('rounds up to the step and leaves exact multiples alone', () => {
    expect(roundUpMinutes(601, 5)).toBe(605);
    expect(roundUpMinutes(600, 5)).toBe(600);
    expect(roundUpMinutes(601, 15)).toBe(615);
    expect(roundUpMinutes(601, 0)).toBe(601);
  });
});

describe('calendar dates', () => {
  it('validates real dates only', () => {
    expect(isValidDate('2028-02-29')).toBe(true);
    expect(isValidDate('2026-02-29')).toBe(false);
    expect(isValidDate('2026-13-01')).toBe(false);
    expect(isValidDate('2026-04-31')).toBe(false);
    expect(isValidDate('2026-4-1')).toBe(false);
  });

  it('adds and subtracts across month, year and leap boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(diffDays('2026-03-28', '2026-03-30')).toBe(2);
    expect(diffDays('2026-03-30', '2026-03-28')).toBe(-2);
    expect(() => addDays('nope', 1)).toThrow(RangeError);
  });

  it('knows the weekday with Sunday as 0', () => {
    expect(dayOfWeek('2026-05-03')).toBe(0);
    expect(dayOfWeek('2026-05-04')).toBe(1);
    expect(dayOfWeek('2026-05-09')).toBe(6);
  });

  it('builds date ranges', () => {
    expect(dateRange('2026-02-27', 3)).toEqual(['2026-02-27', '2026-02-28', '2026-03-01']);
    expect(dateRange('2026-02-27', 0)).toEqual([]);
    expect(dateRange('2026-02-27', -2)).toEqual([]);
  });

  it.each(['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Europe/Rome'])(
    'never shifts the calendar day when the machine is in %s',
    (zone) => {
      vi.stubEnv('TZ', zone);
      expect(formatDate('2026-05-04', 'en-US')).toBe('Mon, May 4');
      expect(
        formatDate('2026-05-04', 'en-US', { day: 'numeric', month: 'long', timeZone: 'Pacific/Kiritimati' }),
      ).toBe('May 4');
      expect(addDays('2026-05-04', 1)).toBe('2026-05-05');
      expect(dayOfWeek('2026-05-04')).toBe(1);
    },
  );

  it('returns unreadable dates unchanged when formatting', () => {
    expect(formatDate('soon')).toBe('soon');
    expect(formatDate('2026-05-04', '!!')).toContain('4');
  });
});

describe('now in a time zone', () => {
  const now = new Date('2026-05-04T23:30:00Z');

  it('reports the local date and time', () => {
    expect(todayInTimeZone('Europe/Rome', now)).toBe('2026-05-05');
    expect(nowTimeInTimeZone('Europe/Rome', now)).toBe('01:30');
    expect(todayInTimeZone('America/New_York', now)).toBe('2026-05-04');
    expect(nowTimeInTimeZone('America/New_York', now)).toBe('19:30');
  });

  it('shows midnight as 00:00', () => {
    expect(nowTimeInTimeZone('UTC', new Date('2026-05-05T00:00:00Z'))).toBe('00:00');
  });

  it('falls back to the machine zone for unknown ids', () => {
    vi.stubEnv('TZ', 'UTC');
    expect(todayInTimeZone('Mars/Olympus', now)).toBe('2026-05-04');
  });
});

describe('zonedDateTimeToUtc', () => {
  const iso = (date: string, time: string, zone: string) =>
    zonedDateTimeToUtc(date, time, zone).toISOString();

  it('converts ordinary local times', () => {
    expect(iso('2026-05-04', '12:00', 'Europe/Rome')).toBe('2026-05-04T10:00:00.000Z');
    expect(iso('2026-01-15', '00:00', 'Asia/Tokyo')).toBe('2026-01-14T15:00:00.000Z');
    expect(iso('2026-05-04', '12:00', 'Asia/Kolkata')).toBe('2026-05-04T06:30:00.000Z');
    expect(iso('2026-05-04', '12:00', 'UTC')).toBe('2026-05-04T12:00:00.000Z');
  });

  it('shifts a skipped spring-forward time later (Europe/Rome)', () => {
    expect(iso('2026-03-29', '01:59', 'Europe/Rome')).toBe('2026-03-29T00:59:00.000Z');
    expect(iso('2026-03-29', '02:30', 'Europe/Rome')).toBe('2026-03-29T01:30:00.000Z');
    expect(iso('2026-03-29', '03:00', 'Europe/Rome')).toBe('2026-03-29T01:00:00.000Z');
  });

  it('takes the first of a repeated autumn time (Europe/Rome)', () => {
    expect(iso('2026-10-25', '01:59', 'Europe/Rome')).toBe('2026-10-24T23:59:00.000Z');
    expect(iso('2026-10-25', '02:30', 'Europe/Rome')).toBe('2026-10-25T00:30:00.000Z');
    expect(iso('2026-10-25', '03:00', 'Europe/Rome')).toBe('2026-10-25T02:00:00.000Z');
  });

  it('applies the same rules west of Greenwich (America/New_York)', () => {
    expect(iso('2026-03-08', '02:30', 'America/New_York')).toBe('2026-03-08T07:30:00.000Z');
    expect(iso('2026-03-08', '09:00', 'America/New_York')).toBe('2026-03-08T13:00:00.000Z');
    expect(iso('2026-11-01', '00:30', 'America/New_York')).toBe('2026-11-01T04:30:00.000Z');
    expect(iso('2026-11-01', '01:30', 'America/New_York')).toBe('2026-11-01T05:30:00.000Z');
    expect(iso('2026-11-01', '02:00', 'America/New_York')).toBe('2026-11-01T07:00:00.000Z');
  });

  it('handles a half-hour DST jump', () => {
    expect(iso('2026-10-04', '02:15', 'Australia/Lord_Howe')).toBe('2026-10-03T15:45:00.000Z');
  });

  it('rejects bad input', () => {
    expect(() => zonedDateTimeToUtc('2026-02-30', '10:00', 'UTC')).toThrow(RangeError);
    expect(() => zonedDateTimeToUtc('2026-02-20', '10am', 'UTC')).toThrow(RangeError);
    expect(() => zonedDateTimeToUtc('2026-02-20', '10:00', 'Mars/Olympus')).toThrow(RangeError);
  });
});
