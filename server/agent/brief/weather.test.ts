import { describe, expect, it } from 'vitest';
import { addDays } from '../../../shared/engine/time.ts';
import type { DailyWeather } from '../../../shared/schemas.ts';
import { monthWeatherNote, packingWeather } from './weather.ts';

function days(
  kind: DailyWeather['kind'],
  count: number,
  extra: Partial<DailyWeather> = {},
  start = '2027-05-01',
): DailyWeather[] {
  return Array.from({ length: count }, (_, i) => ({
    date: addDays(start, i),
    kind,
    condition: 'clear',
    tempMaxC: 21,
    tempMinC: 11,
    ...extra,
  }));
}

describe('packing weather', () => {
  it('is coarse: rounded temperatures and no provider wording', () => {
    const summary = packingWeather(
      days('forecast', 4, { condition: 'rain', summary: 'Scattered showers, 21C', uvIndex: 7 }),
    );
    expect(summary).toBe(
      'Forecast for 4 trip day(s): mild, about 10 to 20 C, rain on most days, strong sun.',
    );
  });

  it('never calls typical climate a forecast', () => {
    expect(packingWeather(days('climate', 3))).toBe(
      'Typical climate (not a forecast) for 3 trip day(s): mild, about 10 to 20 C, mostly dry.',
    );
  });

  it('keeps forecast and climate days apart', () => {
    const summary = packingWeather([
      ...days('forecast', 2, { condition: 'snow', tempMaxC: -3, tempMinC: -9 }),
      ...days('climate', 5),
    ]);
    expect(summary).toContain('Forecast for 2 trip day(s): freezing, about -10 to -5 C');
    expect(summary).toContain('snow possible');
    expect(summary).toContain('Typical climate (not a forecast) for 5 trip day(s): mild');
  });

  it('says nothing about days without figures', () => {
    expect(packingWeather([])).toBeUndefined();
    expect(packingWeather(days('forecast', 2, { tempMaxC: Number.NaN }))).toBeUndefined();
  });
});

describe('the weather line of an idea', () => {
  it('describes the month from climate days', () => {
    const note = monthWeatherNote(
      [...days('climate', 30), ...days('forecast', 1, { tempMaxC: 40 }, '2027-05-31')],
      'metric',
    );
    expect(note).toBe('Typical for May: days around 21°C, nights around 11°C, mostly dry.');
  });

  it('says forecast when that is what it has', () => {
    expect(monthWeatherNote(days('forecast', 10), 'metric')).toMatch(/^Forecast for May 1 to May 10: /);
    expect(monthWeatherNote(days('observed', 1), 'metric')).toMatch(/^Recorded May 1: /);
  });

  it('uses the traveler’s units', () => {
    expect(monthWeatherNote(days('climate', 8), 'imperial')).toContain(
      'days around 70°F, nights around 52°F',
    );
  });

  it('is left out without data', () => {
    expect(monthWeatherNote([], 'metric')).toBeUndefined();
  });
});
