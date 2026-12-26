import { describe, expect, it, vi } from 'vitest';
import { act, day, random } from '../__fixtures__/builders.ts';
import type { Activity } from '../schemas.ts';
import { clusterByProximity, isOrderAnchor, optimizeDayOrder } from './optimize.ts';

const at = (id: string, lat: number, extra: Partial<Activity> = {}) =>
  act(id, '09:00', { coordinates: { lat, lng: 0 }, ...extra });

describe('optimizeDayOrder', () => {
  it('untangles a zig-zag', () => {
    const plan = day([at('a', 0), at('c', 0.02), at('b', 0.01), at('d', 0.03)]);
    const result = optimizeDayOrder(plan, { start: { lat: 0, lng: 0 } });
    expect(result.activityIds).toEqual(['a', 'b', 'c', 'd']);
    expect(result.changed).toBe(true);
    expect(result.afterMinutes).toBeLessThan(result.beforeMinutes);
  });

  it('keeps anchors in place and optimises around them', () => {
    const plan = day([
      at('far', 0.05),
      at('near', 0.01),
      at('lunch', 0.0, { type: 'food' }),
      at('y', 0.04),
      at('x', 0.02),
      at('booked', 0.06, { isLocked: true }),
    ]);
    const result = optimizeDayOrder(plan);
    expect(result.activityIds).toEqual(['far', 'near', 'lunch', 'x', 'y', 'booked']);
  });

  it('leaves a stop that is meant for the evening there, once it is evening', () => {
    const order = (time: string) =>
      optimizeDayOrder(
        day([
          at('far', 0.05),
          at('museum', 0.04),
          at('sunset', 0.045, { time, tags: ['outdoor', 'evening'] }),
        ]),
        { start: { lat: 0.05, lng: 0 } },
      ).activityIds;
    expect(order('18:45')).toEqual(['far', 'museum', 'sunset']);
    expect(order('11:00')).toEqual(['far', 'sunset', 'museum']);
  });

  it('leaves a stop where it is when the traveler gave it its time', () => {
    const plan = day([at('far', 0.05), at('tour', 0.045, { timeChosen: true }), at('near', 0.04)]);
    const from = { start: { lat: 0, lng: 0 } };
    expect(optimizeDayOrder(plan, from).activityIds[1]).toBe('tour');
  });

  it('uses the travel matrix when given', () => {
    const plan = day([at('a', 0), at('b', 0.01), at('c', 0.02)]);
    // By road, b is a dead end: a -> c -> b is much quicker.
    const matrixMinutes = [
      [0, 60, 5],
      [60, 0, 60],
      [5, 5, 0],
    ];
    const result = optimizeDayOrder(plan, { matrixMinutes, start: { lat: 0, lng: 0 } });
    expect(result.activityIds).toEqual(['a', 'c', 'b']);
    expect(result).toMatchObject({ beforeMinutes: 120, afterMinutes: 10, changed: true });
  });

  it('ignores savings too small to matter', () => {
    const plan = day([at('a', 0), at('c', 0.0102), at('b', 0.01), at('d', 0.08)]);
    const result = optimizeDayOrder(plan, { start: { lat: 0, lng: 0 } });
    expect(result.changed).toBe(false);
    expect(result.activityIds).toEqual(['a', 'c', 'b', 'd']);
    expect(result.afterMinutes).toBe(result.beforeMinutes);
  });

  it('anchors anything without coordinates and handles tiny days', () => {
    expect(isOrderAnchor(act('a', '09:00'))).toBe(true);
    expect(optimizeDayOrder(day([]))).toEqual({
      activityIds: [],
      beforeMinutes: 0,
      afterMinutes: 0,
      changed: false,
    });
    expect(optimizeDayOrder(day([at('a', 0)])).activityIds).toEqual(['a']);
    const hotel = day([at('a', 0.05), act('nowhere', '10:00'), at('b', 0)]);
    expect(optimizeDayOrder(hotel).activityIds).toEqual(['a', 'nowhere', 'b']);
  });

  it('solves long runs with the heuristic', () => {
    const order = [0, 7, 3, 9, 1, 11, 5, 2, 10, 4, 8, 6];
    const plan = day(order.map((i) => at(`p${i}`, i * 0.01)));
    const result = optimizeDayOrder(plan, { start: { lat: 0, lng: 0 } });
    expect(result.activityIds).toEqual(Array.from({ length: 12 }, (_, i) => `p${i}`));
  });

  it('property: returns a permutation with anchors fixed and never costs more', () => {
    const next = random(11);
    for (let run = 0; run < 150; run++) {
      const activities = Array.from({ length: Math.floor(next() * 13) }, (_, i) => {
        const roll = next();
        return act(`x${i}`, '09:00', {
          type: roll > 0.85 ? 'food' : 'culture',
          isLocked: roll < 0.1,
          ...(next() > 0.1 ? { coordinates: { lat: next() / 10, lng: next() / 10 } } : {}),
        });
      });
      const result = optimizeDayOrder(day(activities), next() > 0.5 ? { end: { lat: 0, lng: 0 } } : {});
      expect([...result.activityIds].sort()).toEqual(activities.map((a) => a.id).sort());
      expect(result.afterMinutes).toBeLessThanOrEqual(result.beforeMinutes);
      activities.forEach((activity, i) => {
        if (isOrderAnchor(activity)) expect(result.activityIds[i]).toBe(activity.id);
      });
    }
  });
});

describe('clusterByProximity', () => {
  const point = (id: string, lat: number, lng: number) => ({ id, location: { lat, lng } });
  const points = [
    point('a1', 0, 0),
    point('b1', 1, 1),
    point('a2', 0.001, 0),
    point('c1', -1, 1),
    point('b2', 1.001, 1),
    point('a3', 0, 0.001),
  ];

  it('groups neighbours together, deterministically', () => {
    const groups = clusterByProximity(points, 3);
    expect(groups).toEqual([['a1', 'a2', 'a3'], ['b1', 'b2'], ['c1']]);
    const shuffled = clusterByProximity([...points].reverse(), 3)
      .map((g) => [...g].sort())
      .sort();
    expect(shuffled).toEqual(groups.map((g) => [...g].sort()).sort());
  });

  it('breaks ties the same way whatever the locale of the machine', () => {
    const tied = ['aa', 'b', 'z'].map((id) => point(id, 0, 0));
    const expected = clusterByProximity(tied, 2);
    // Danish collation sorts "aa" after "z".
    const danish = new Intl.Collator('da-DK');
    vi.spyOn(String.prototype, 'localeCompare').mockImplementation(function (this: string, other: string) {
      return danish.compare(String(this), other);
    });
    expect(clusterByProximity(tied, 2)).toEqual(expected);
  });

  it('handles degenerate inputs', () => {
    expect(clusterByProximity([], 3)).toEqual([]);
    expect(clusterByProximity(points, 0)).toEqual([]);
    expect(clusterByProximity(points, 1)[0]).toHaveLength(6);
    expect(clusterByProximity(points, 20)).toHaveLength(6);
    const same = [point('x', 0, 0), point('y', 0, 0), point('z', 0, 0)];
    const groups = clusterByProximity(same, 2);
    expect(groups).toHaveLength(2);
    expect(groups.flat().sort()).toEqual(['x', 'y', 'z']);
  });
});
