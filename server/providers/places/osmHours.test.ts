import { beforeEach, describe, expect, it } from 'vitest';
import { lookupOsmHours } from './osmHours.ts';
import { down, fakeClock, onMap, settle, testContext, type Responder } from './testkit.ts';
import type { Spot } from './__fixtures__/openMap.ts';

const at = { lat: 41.8986, lng: 12.4768 };

/** Something `north` meters north of the pin. */
const spot = (id: number, kind: string, name: string, hours?: string, north = 5): Spot => {
  const [key = '', value = ''] = kind.split('=');
  return {
    ref: `way/${id}`,
    at: { lat: at.lat + north / 111_320, lng: at.lng },
    tags: { [key]: value, name, ...(hours ? { opening_hours: hours } : {}) },
  };
};

function setup(respond: Responder) {
  const { ctx, sent } = testContext({}, respond);
  const lookUp = (name: string) => settle(lookupOsmHours(ctx, { name, location: at }));
  return { sent, lookUp, idOf: async (name: string) => (await lookUp(name))?.osmId };
}

beforeEach(fakeClock);

describe('lookupOsmHours', () => {
  const nearby = [
    spot(1, 'shop=gift', 'Bar del Pantheon Shop', '24/7'),
    spot(2, 'tourism=attraction', 'Pantheon', 'Mo-Su 09:00-19:00'),
    spot(3, 'amenity=restaurant', 'Armando al Pantheon', 'Mo-Sa 12:00-23:00'),
  ];

  it('takes the hours of what has that name, within a short walk of the pin', async () => {
    const { lookUp, sent } = setup(onMap(nearby));
    const found = await lookUp('Pantheon');
    expect(found?.osmId).toBe('osm:way/2');
    expect(found?.openingHours.weekdayDescriptions?.[0]).toBe('Monday: 09:00 – 19:00');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url.searchParams.get('bounded')).toBe('1');
    const [west = 0, , east = 0] = (sent[0]?.url.searchParams.get('viewbox') ?? '').split(',').map(Number);
    expect((east - west) * 111_320 * Math.cos((at.lat * Math.PI) / 180)).toBeCloseTo(500, -1);
  });

  it('ignores the city in our own label, and the words that the map writes in its own language', async () => {
    const { idOf } = setup(onMap([...nearby, spot(4, 'tourism=museum', 'Palazzo Pitti', '24/7')]));
    await expect(idOf('Armando al Pantheon, Rome, Italy')).resolves.toBe('osm:way/3');
    await expect(idOf('Pitti Palace, Rome')).resolves.toBe('osm:way/4');
  });

  it('finds a palace around the pin, but not the next branch of a shop', async () => {
    const { idOf } = setup(
      onMap([
        spot(1, 'tourism=museum', 'Grand Palace', 'Mo-Su 10:00-18:00', 200),
        spot(2, 'tourism=gallery', 'Grand Palace Gallery', '24/7', 200),
        spot(3, 'shop=supermarket', 'Super Mart', 'Mo-Sa 08:00-20:00', 200),
      ]),
    );
    await expect(idOf('Grand Palace')).resolves.toBe('osm:way/1');
    await expect(idOf('Super Mart')).resolves.toBeUndefined();
    await expect(idOf('Palace Gallery')).resolves.toBeUndefined();
  });

  it('knows that a square is open at any hour, but not what else goes by its name', async () => {
    const square = spot(5, 'place=square', 'Piazza Navona');
    const { lookUp } = setup(onMap([...nearby, square]));
    expect(await lookUp('Piazza Navona, Rome')).toMatchObject({
      osmId: 'osm:way/5',
      openingHours: { periods: [{ open: { day: 0, hour: 0, minute: 0 } }] },
    });
    const church = spot(6, 'amenity=place_of_worship', 'Santa Croce');
    const quarter = spot(7, 'place=quarter', 'Santa Croce', undefined, 1);
    await expect(setup(onMap([quarter, church])).lookUp('Santa Croce')).resolves.toBeNull();
    const before = spot(8, 'place=square', 'Piazza di Santa Croce');
    await expect(setup(onMap([before])).lookUp('Santa Croce')).resolves.toBeNull();
  });

  it('prefers no answer to a wrong one', async () => {
    const { idOf, sent } = setup(onMap(nearby));
    await expect(idOf('Sant Eustachio')).resolves.toBeUndefined();
    const asked = sent.length;
    await expect(idOf('  ')).resolves.toBeUndefined();
    expect(sent).toHaveLength(asked);
  });

  it('never throws', async () => {
    await expect(setup(down).lookUp('Pantheon')).resolves.toBeNull();
    await expect(setup(() => ({ error: 'nope' })).lookUp('Pantheon')).resolves.toBeNull();
  });
});
