import { describe, expect, it } from 'vitest';
import { act, leg, option } from '../__fixtures__/builders.ts';
import {
  classifyTransportMode,
  getSelectedOption,
  legMinutes,
  legPreferences,
  parseDurationText,
  parseLegacyTransport,
  pickDefaultOption,
  walkLimitMinutes,
} from './transport.ts';

describe('parseLegacyTransport', () => {
  it('reads the v1 format', () => {
    expect(parseLegacyTransport('Walk: 15m (Free) | Uber: 5m ($12) | Metro: 10m ($2)')).toEqual([
      { id: 'walk', mode: 'walk', label: 'Walk', durationMinutes: 15, cost: 0, source: 'llm' },
      { id: 'taxi', mode: 'taxi', label: 'Uber', durationMinutes: 5, cost: 12, source: 'llm' },
      { id: 'transit', mode: 'transit', label: 'Metro', durationMinutes: 10, cost: 2, source: 'llm' },
    ]);
  });

  it('gives repeated modes distinct ids', () => {
    const options = parseLegacyTransport('Bus: 20m ($2) | Metro: 12m ($2) | Tram: 18m');
    expect(options.map((o) => o.id)).toEqual(['transit', 'transit-2', 'transit-3']);
    expect(options[2]).not.toHaveProperty('cost');
  });

  it('tolerates the ways a model writes durations and prices', () => {
    const [a, b, c, d, e] = parseLegacyTransport(
      'Train: 1h 10m (€12,50) | Walk: approx. 20 mins | Taxi: 15-20 min (~$10-15) | Drive 1.5 hours (30 EUR) | Bus 4: 9 min',
    );
    expect(a).toMatchObject({ durationMinutes: 70, cost: 12.5 });
    expect(b).toMatchObject({ mode: 'walk', durationMinutes: 20 });
    expect(c).toMatchObject({ durationMinutes: 20, cost: 15 });
    expect(d).toMatchObject({ mode: 'drive', durationMinutes: 90, cost: 30 });
    expect(e).toMatchObject({ mode: 'transit', label: 'Bus 4', durationMinutes: 9 });
    expect(e).not.toHaveProperty('cost');
  });

  it('reads thousands separators and unbracketed prices', () => {
    expect(parseLegacyTransport('Taxi: 25 min (¥3,200)')[0]?.cost).toBe(3200);
    expect(parseLegacyTransport('Taxi: 25 min $14')[0]?.cost).toBe(14);
    expect(parseLegacyTransport('Metro: 8 min (Line 4)')[0]).not.toHaveProperty('cost');
  });

  it.each([undefined, '', 'End of Day', 'N/A', '-', 'Walk: nearby', '|||'])(
    'returns nothing for %j',
    (raw) => {
      expect(parseLegacyTransport(raw)).toEqual([]);
    },
  );

  it('parses durations without confusing distances', () => {
    expect(parseDurationText('2h')).toBe(120);
    expect(parseDurationText('1 hr 5')).toBe(65);
    expect(parseDurationText('45 minutes')).toBe(45);
    expect(parseDurationText("12'")).toBe(12);
    expect(parseDurationText('500m')).toBeNull();
    expect(parseDurationText('2 km')).toBeNull();
    expect(parseDurationText('2 km, 25 min')).toBe(25);
  });

  it('classifies mode names', () => {
    expect(classifyTransportMode('On foot')).toBe('walk');
    expect(classifyTransportMode('Cable car')).toBe('transit');
    expect(classifyTransportMode('Water taxi')).toBe('taxi');
    expect(classifyTransportMode('Tuk-tuk')).toBe('taxi');
    expect(classifyTransportMode('Rental car')).toBe('drive');
    expect(classifyTransportMode('Bike share')).toBe('bicycle');
    expect(classifyTransportMode('Gondola')).toBe('other');
  });
});

describe('choosing an option', () => {
  const walk = option('walk', 18, { cost: 0 });
  const transit = option('transit', 12);
  const taxi = option('taxi', 6);
  const all = [walk, transit, taxi];

  it('walks when it is short enough', () => {
    expect(pickDefaultOption(all)).toBe(walk);
    expect(pickDefaultOption(all, { maxWalkMinutes: 15 })).toBe(taxi);
  });

  it('shortens the walk for reduced mobility', () => {
    expect(walkLimitMinutes({ mobility: 'limited_walking' })).toBe(10);
    expect(walkLimitMinutes({ mobility: 'wheelchair', maxWalkMinutes: 40 })).toBe(15);
    expect(walkLimitMinutes({ mobility: 'none', maxWalkMinutes: 40 })).toBe(40);
    expect(walkLimitMinutes({ avoid: ['long_walks'] })).toBe(12);
    expect(pickDefaultOption(all, { mobility: 'stroller' })).toBe(taxi);
  });

  it('follows the preferred modes in order, counting taxis as driving', () => {
    const prefs = { maxWalkMinutes: 5, transportModes: ['transit' as const, 'drive' as const] };
    expect(pickDefaultOption(all, prefs)).toBe(transit);
    expect(pickDefaultOption([walk, taxi], prefs)).toBe(taxi);
    expect(pickDefaultOption(all, { maxWalkMinutes: 5, transportModes: ['walk'] })).toBe(taxi);
  });

  it('supposes public transport where no mode was named, and the car of those who come in one', () => {
    const far = [option('walk', 45), transit, taxi];
    expect(pickDefaultOption(far, legPreferences({}, 'flight'))).toBe(transit);
    expect(pickDefaultOption(far, legPreferences({}, 'car'))).toBe(taxi);
    expect(pickDefaultOption(far, legPreferences({ transportModes: ['drive'] }, 'flight'))).toBe(taxi);
  });

  it('keeps the only choice even when it is a long walk', () => {
    expect(pickDefaultOption([option('walk', 55)])?.durationMinutes).toBe(55);
    expect(pickDefaultOption([])).toBeUndefined();
  });

  it('avoids cycling for travelers with reduced mobility', () => {
    const bike = option('bicycle', 4);
    expect(pickDefaultOption([walk, bike, transit], { mobility: 'wheelchair' })).toBe(transit);
  });

  it('honours an explicit selection and falls back when it is stale', () => {
    expect(getSelectedOption({ options: all, selectedOptionId: 'transit' })).toBe(transit);
    expect(getSelectedOption({ options: all, selectedOptionId: 'gone' })).toBe(walk);
    expect(getSelectedOption(undefined)).toBeUndefined();
    expect(legMinutes(act('a', '09:00', { leg: leg(transit) }))).toBe(12);
    expect(legMinutes(act('a', '09:00'))).toBe(15);
    expect(legMinutes(act('a', '09:00', { leg: leg() }), 0)).toBe(0);
  });
});

describe('legacy prices', () => {
  it('does not read "free cancellation" as a free ride', () => {
    expect(parseLegacyTransport('Taxi: 10m ($15, free cancellation)')[0]?.cost).toBe(15);
    expect(parseLegacyTransport('Walk: 10m (car-free streets)')[0]?.cost).toBe(0);
  });
});

describe('untrusted transport text', () => {
  it('stays cheap on pathological input', () => {
    const started = performance.now();
    for (const text of ['1'.repeat(50_000), `Walk:${' '.repeat(50_000)}x`, '1 '.repeat(25_000)]) {
      parseLegacyTransport(text);
      parseDurationText(text);
    }
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
