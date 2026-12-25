import { describe, expect, it } from 'vitest';
import { act, leg, option, trip } from '../__fixtures__/builders.ts';
import { computeBudget } from './budget.ts';

const sample = trip(
  [
    [
      act('museum', '09:00', {
        estimatedCost: 40,
        actualCost: 36,
        leg: leg(option('transit', 10, { cost: 4 })),
      }),
      act('lunch', '12:00', { type: 'food', estimatedCost: 60, leg: leg(option('walk', 5, { cost: 0 })) }),
      // A stale leg on the last stop must not be counted.
      act('park', '15:00', { type: 'nature', leg: leg(option('taxi', 10, { cost: 99 })) }),
    ],
    [
      act('dinner', '19:00', { type: 'food', estimatedCost: 80.1 }),
      act('show', '21:00', { estimatedCost: 0.2 }),
    ],
  ],
  { totalBudget: 200, travelers: 2 },
);

describe('computeBudget', () => {
  it('prefers actual costs and adds selected transport', () => {
    const budget = computeBudget(sample);
    expect(budget).toMatchObject({
      currency: 'EUR',
      total: 180.3,
      planned: 184.3,
      actual: 36,
      transport: 4,
      perPerson: 90.15,
      perDayAverage: 90.15,
      remaining: 19.7,
      overBudget: false,
      hasBudget: true,
    });
    expect(budget.byDay).toEqual([
      { dayNumber: 1, total: 100 },
      { dayNumber: 2, total: 80.3 },
    ]);
    expect(budget.byType).toMatchObject({ culture: 36.2, food: 140.1, transport: 4, nature: 0, shopping: 0 });
    expect(Object.values(budget.byType).reduce((a, b) => a + b, 0)).toBeCloseTo(budget.total, 6);
  });

  it('reports going over budget, but not without one', () => {
    expect(computeBudget({ ...sample, totalBudget: 100 })).toMatchObject({
      overBudget: true,
      remaining: -80.3,
    });
    expect(computeBudget({ ...sample, totalBudget: 180.3 }).overBudget).toBe(false);
    expect(computeBudget({ ...sample, totalBudget: 0 })).toMatchObject({
      hasBudget: false,
      overBudget: false,
      remaining: 0,
    });
  });

  it('shows a budget met to the cent as zero left, not minus zero', () => {
    const exact = trip(
      [[0.1, 0.2, 0.3].map((estimatedCost, i) => act(`s${i}`, '09:00', { estimatedCost }))],
      { totalBudget: 0.6 },
    );
    expect(Object.is(computeBudget(exact).remaining, 0)).toBe(true);
  });

  it('handles empty trips and missing traveler counts', () => {
    const empty = computeBudget(trip([]));
    expect(empty).toMatchObject({ total: 0, perDayAverage: 0, perPerson: 0, byDay: [] });
  });
});
