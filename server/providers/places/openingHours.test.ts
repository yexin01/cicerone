import { describe, expect, it } from 'vitest';
import { checkOpen } from '../../../shared/engine/hours.ts';
import { parseOsmOpeningHours } from './openingHours.ts';

/** 2027-03-31 is a Wednesday. */
const rome = { location: { lat: 41.9, lng: 12.5 }, timeZone: 'Europe/Rome', date: '2027-03-31' };
const parse = (value: string, where = rome) => parseOsmOpeningHours(value, where);
const week = (value: string, where = rome) => parse(value, where)?.weekdayDescriptions;
const at = (day: number, hour: number, minute = 0) => ({ day, hour, minute });

describe('parseOsmOpeningHours', () => {
  it('reads an ordinary week', () => {
    const hours = parse('Mo-Fr 09:00-18:00; Sa 10:00-14:00; Su off');
    expect(hours?.periods).toEqual([
      { open: at(1, 9), close: at(1, 18) },
      { open: at(2, 9), close: at(2, 18) },
      { open: at(3, 9), close: at(3, 18) },
      { open: at(4, 9), close: at(4, 18) },
      { open: at(5, 9), close: at(5, 18) },
      { open: at(6, 10), close: at(6, 14) },
    ]);
    expect(hours?.weekdayDescriptions).toEqual([
      'Monday: 09:00 – 18:00',
      'Tuesday: 09:00 – 18:00',
      'Wednesday: 09:00 – 18:00',
      'Thursday: 09:00 – 18:00',
      'Friday: 09:00 – 18:00',
      'Saturday: 10:00 – 14:00',
      'Sunday: Closed',
    ]);
  });

  it.each(['24/7', 'Mo-Su 00:00-24:00'])('marks %s as always open', (value) => {
    const hours = parse(value);
    expect(hours?.periods).toEqual([{ open: at(0, 0) }]);
    expect(hours?.weekdayDescriptions?.[0]).toBe('Monday: Open 24 hours');
  });

  it('keeps openings that run past midnight on the day they start', () => {
    const hours = parse('Fr-Sa 18:00-02:00');
    expect(hours?.periods).toEqual([
      { open: at(5, 18), close: at(6, 2) },
      { open: at(6, 18), close: at(0, 2) },
    ]);
    // Saturday 2027-04-03, 01:00: still the Friday night
    expect(checkOpen(hours, '2027-04-03', 60, 30).status).toBe('open');
  });

  it('lets a night belong to the day it begins on, whatever a rule says about the next one', () => {
    expect(week('Mo-Th 17:00-01:00; Fr 17:00-03:00; Sa 15:00-03:00; Su 15:00-23:00')?.slice(3)).toEqual([
      'Thursday: 17:00 – 01:00',
      'Friday: 17:00 – 03:00',
      'Saturday: 15:00 – 03:00',
      'Sunday: 15:00 – 23:00',
    ]);
    expect(week('18:00-02:00; We off')?.slice(1, 4)).toEqual([
      'Tuesday: 18:00 – 02:00',
      'Wednesday: Closed',
      'Thursday: 18:00 – 02:00',
    ]);
    // no night at all
    expect(week('Mo-Fr 00:00-24:00; Sa 10:00-14:00; Su 00:00-05:00')?.slice(4)).toEqual([
      'Friday: Open 24 hours',
      'Saturday: 10:00 – 14:00',
      'Sunday: 00:00 – 05:00',
    ]);
  });

  it('cuts openings longer than a day at midnight', () => {
    const hours = parse('Mo off; Tu-Su 00:00-24:00');
    expect(hours?.periods).toContainEqual({ open: at(2, 0), close: at(3, 0) });
    expect(hours?.periods).toHaveLength(6);
    expect(week('Mo off; Tu-Su 00:00-24:00')?.[0]).toBe('Monday: Closed');
  });

  it('supports split days', () => {
    expect(week('Mo-Sa 12:00-14:30,19:00-23:00')?.[0]).toBe('Monday: 12:00 – 14:30, 19:00 – 23:00');
  });

  it.each([
    'Mo-Fr 09:00-19:00; PH off',
    'Mo-Fr 09:00-19:00, PH off',
    'Mo-Fr 09:00-19:00; PH 10:00-12:00',
    'Mo-Fr,PH 09:00-19:00; SH off',
    'PH off; Mo-Fr 09:00-19:00; PH -1 day 09:00-12:00',
    'Mo-Tu 09:00-19:00, PH off, Jan-Dec We-Fr 09:00-19:00',
    'Mo-Fr 09:00-19:00 || "call us"',
  ])('ignores holiday rules and fallbacks in %s', (value) => {
    expect(week(value)).toEqual([
      'Monday: 09:00 – 19:00',
      'Tuesday: 09:00 – 19:00',
      'Wednesday: 09:00 – 19:00',
      'Thursday: 09:00 – 19:00',
      'Friday: 09:00 – 19:00',
      'Saturday: Closed',
      'Sunday: Closed',
    ]);
  });

  it('keeps the weekdays of a list that also names holidays', () => {
    expect(week('PH,Su off; Mo-Sa 09:00-19:00')?.[6]).toBe('Sunday: Closed');
    expect(week('Sa-Su,PH 10:00-14:00')?.[5]).toBe('Saturday: 10:00 – 14:00');
  });

  it('applies the season of the visit', () => {
    const summer = 'Apr-Oct: Mo-Su 09:00-19:00; Nov-Mar: Mo-Su 09:00-16:30';
    expect(week(summer, { ...rome, date: '2027-07-14' })?.[0]).toBe('Monday: 09:00 – 19:00');
    expect(week(summer, { ...rome, date: '2027-12-01' })?.[0]).toBe('Monday: 09:00 – 16:30');
    expect(parse('Nov-Feb 09:00-17:00', { ...rome, date: '2027-07-14' })?.periods).toEqual([]);
  });

  it('computes sunset in the time of the place, not of the server', () => {
    const tokyo = { location: { lat: 35.68, lng: 139.69 }, timeZone: 'Asia/Tokyo', date: '2027-06-21' };
    const [first] = parse('sunrise-sunset', tokyo)?.periods ?? [];
    expect(first?.open.hour).toBe(4);
    expect(first?.close?.hour).toBe(19);
  });

  it('marks an open end without inventing a closing time in words', () => {
    expect(week('Mo-Su 18:00+')?.[0]).toBe('Monday: from 18:00');
  });

  it.each(['off', 'Mo-Su closed', 'closed "for repairs"'])('reads %s as closed all week', (value) => {
    expect(parse(value)?.periods).toEqual([]);
  });

  it('does not take a comment for a closure', () => {
    expect(week('Mo-Fr 09:00-18:00 open "closed for lunch"')?.[0]).toBe('Monday: 09:00 – 18:00');
  });

  it.each([
    'nonsense hours here',
    '',
    '   ',
    'PH off',
    // it says when they are closed, not when they are open
    'Mo off',
    'Mo,Tu off; Dec 25 off',
    '"by appointment"',
    'Mo-Fr 09:00-18:00 unknown',
    // data for a year that is over says nothing about now
    '2025 Mo-Fr 09:00-18:00',
    `Mo ${'09:00-10:00,'.repeat(40)}11:00-12:00`,
  ])('knows nothing about %j', (value) => {
    expect(parse(value)).toBeUndefined();
  });

  it('knows nothing for a date it cannot read', () => {
    expect(parse('24/7', { ...rome, date: 'tomorrow' })).toBeUndefined();
  });
});
