import { describe, expect, it, vi } from 'vitest';
import { dayColor } from '../../components/ui/index.ts';
import { PIN_SPACING, declutter } from './declutter.ts';
import { googleCamera } from './googleCamera.ts';
import { lineStyle } from './lineStyle.ts';
import type { MapLine } from './mapModel.ts';
import { paintPin } from './pinFace.ts';
import { fromWorldPixel, worldPixel } from './projection.ts';

const distance = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot(a.x - b.x, a.y - b.y);

describe('projection', () => {
  it('turns pixels back into the same place', () => {
    const at = { lat: 43.7696, lng: 11.2558 };
    const back = fromWorldPixel(worldPixel(at, 14), 14);
    expect(back.lat).toBeCloseTo(at.lat, 9);
    expect(back.lng).toBeCloseTo(at.lng, 9);
  });

  it('puts the equator and meridian in the middle of the world', () => {
    expect(worldPixel({ lat: 0, lng: 0 }, 1)).toEqual({ x: 256, y: 256 });
  });
});

describe('googleCamera', () => {
  const insets = { top: 60, right: 40, bottom: 80, left: 40 };
  const open = () => {
    const div = document.createElement('div');
    Object.defineProperties(div, { clientWidth: { value: 800 }, clientHeight: { value: 600 } });
    const map = {
      getZoom: () => 12,
      getDiv: () => div,
      fitBounds: vi.fn(),
      moveCamera: vi.fn(),
      addListener: vi.fn(),
      setZoom: vi.fn(),
    };
    return { map, camera: googleCamera(map as unknown as google.maps.Map) };
  };

  it('stops at the streets for two stops on one of them, and never corrects the zoom later', () => {
    const { map, camera } = open();
    camera.fit(
      [
        { lat: 43.7731, lng: 11.256 },
        { lat: 43.7736, lng: 11.2566 },
      ],
      insets,
      false,
    );
    expect(map.fitBounds).not.toHaveBeenCalled();
    expect(map.moveCamera).toHaveBeenCalledWith(expect.objectContaining({ zoom: 16 }));
    // Left behind, it would undo the traveler's own next zoom.
    expect(map.addListener).not.toHaveBeenCalled();
  });

  it('leaves everything further apart to the map', () => {
    const { map, camera } = open();
    camera.fit(
      [
        { lat: 43.7731, lng: 11.256 },
        { lat: 43.7625, lng: 11.2386 },
      ],
      insets,
      false,
    );
    expect(map.fitBounds).toHaveBeenCalledOnce();
    expect(map.moveCamera).not.toHaveBeenCalled();
  });
});

describe('declutter', () => {
  const zoom = 14;
  const placed = (pins: Array<{ key: string; at: { lat: number; lng: number } }>) => {
    const offsets = declutter(pins, zoom);
    return pins.map((pin) => {
      const { x, y } = worldPixel(pin.at, zoom);
      const offset = offsets.get(pin.key) ?? { dx: 0, dy: 0 };
      return { key: pin.key, x: x + offset.dx, y: y + offset.dy };
    });
  };

  it('leaves pins with room alone', () => {
    const offsets = declutter(
      [
        { key: 'a', at: { lat: 43.77, lng: 11.25 } },
        { key: 'b', at: { lat: 43.78, lng: 11.27 } },
      ],
      zoom,
    );
    expect(offsets.size).toBe(0);
  });

  it('spreads stacked and nearly stacked pins until each can be seen', () => {
    const here = { lat: 41.8992, lng: 12.4768 };
    const pins = [
      { key: 'a', at: here },
      { key: 'b', at: here },
      { key: 'c', at: here },
      { key: 'd', at: { lat: 41.8993, lng: 12.4771 } },
      { key: 'e', at: { lat: 41.8986, lng: 12.4766 } },
    ];
    const result = placed(pins);
    for (const [i, a] of result.entries()) {
      for (const b of result.slice(i + 1)) {
        expect(distance(a, b), `${a.key}/${b.key}`).toBeGreaterThan(PIN_SPACING - 4);
      }
    }
    // The first of two goes left.
    const pair = placed(pins.slice(0, 2));
    expect(pair[0]!.x).toBeLessThan(pair[1]!.x);
  });
});

describe('lineStyle', () => {
  const line = (over: Partial<MapLine> = {}): MapLine => ({
    key: 'a>b',
    dayNumber: 2,
    color: 2,
    fromId: 'a',
    toId: 'b',
    path: [],
    estimated: false,
    mode: 'transit',
    emphasis: 'normal',
    ...over,
  });

  it('never draws an estimate like a measured route', () => {
    const measured = lineStyle(line(), null, 'light');
    const estimate = lineStyle(line({ estimated: true }), null, 'light');
    expect(measured.dash).toBeNull();
    expect(estimate.dash).not.toBeNull();
    const walking = lineStyle(line({ mode: 'walk' }), null, 'light');
    expect(walking.dash).not.toEqual(estimate.dash);
    expect(lineStyle(line({ mode: 'drive' }), null, 'light').weight).toBeGreaterThan(measured.weight);
  });

  it('brings out the day and the leg that leads to the highlighted stop', () => {
    const faint = lineStyle(line({ emphasis: 'faint' }), null, 'light');
    const strong = lineStyle(line({ emphasis: 'strong' }), null, 'light');
    const leading = lineStyle(line({ emphasis: 'faint' }), 'b', 'light');
    expect(faint.opacity).toBeLessThan(strong.opacity);
    expect(leading.opacity).toBe(1);
    expect(leading.order).toBeGreaterThan(strong.order);
    expect(lineStyle(line(), 'a', 'light').opacity).toBe(lineStyle(line(), null, 'light').opacity);
  });

  it('lightens the day colour on dark tiles', () => {
    expect(lineStyle(line(), null, 'light').color).toBe(dayColor(2).hex);
    expect(lineStyle(line(), null, 'dark').color).toMatch(/^#[0-9a-f]{6}$/);
    expect(lineStyle(line(), null, 'dark').color).not.toBe(dayColor(2).hex);
  });
});

describe('paintPin', () => {
  it('only ever sets text as text', () => {
    const element = document.createElement('span');
    const hostile = '<img src=x onerror=alert(1)>';
    paintPin(element, { kind: 'preview', label: hostile, selected: true });
    expect(element.querySelector('img')).toBeNull();
    expect(element).toHaveTextContent(hostile);
    expect(element.className).toContain('is-selected');
  });

  it('keeps the number and the name apart, so that the pin’s name contains what is seen', () => {
    const element = document.createElement('span');
    paintPin(element, { kind: 'stop', number: 3, hovered: true, label: 'Uffizi' });
    expect(element.textContent).toBe('3 Uffizi');
  });

  it('changes a pin in place, so that a press in progress still lands', () => {
    const element = document.createElement('span');
    paintPin(element, { kind: 'stop', number: 3, color: 2 });
    const content = element.querySelector('.trip-pin-content');
    paintPin(element, { kind: 'stop', number: 3, color: 2, hovered: true, label: 'Uffizi' });
    expect(element.querySelector('.trip-pin-content')).toBe(content);
    expect(content).toHaveTextContent('3');
    expect(element.style.getPropertyValue('--pin-color')).toBe('var(--day-2)');
  });

  it('draws an icon for places that have no number, and none on faint pins', () => {
    const element = document.createElement('span');
    paintPin(element, { kind: 'stay' });
    expect(element.querySelector('svg')).not.toBeNull();
    paintPin(element, { kind: 'stop', number: 4, faint: true });
    expect(element).toHaveTextContent('');
  });
});
