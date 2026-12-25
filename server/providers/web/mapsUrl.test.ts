import { describe, expect, it } from 'vitest';
import { isGoogleMapsUrl, mapsPage, parseMapsUrl, type MapsRef } from './mapsUrl.ts';

const COLOSSEUM =
  'https://www.google.com/maps/place/Colosseum/@41.8902,12.4870,17z/data=!3m1!4b1!4m6!3m5!1s0x132f61b6532013ad:0x28f1c82e908503c4!8m2!3d41.8902102!4d12.4922309!16zL20vMGQ1cXg?entry=ttu';

describe('parseMapsUrl', () => {
  it.each<[string, Partial<MapsRef>]>([
    [
      COLOSSEUM,
      {
        kind: 'place',
        name: 'Colosseum',
        lat: 41.8902102,
        lng: 12.4922309,
        coordSource: 'pin',
        zoom: 17,
        cid: '2950359333223072708',
      },
    ],
    [
      'https://www.google.it/maps/place/Trattoria+Da+Enzo+al+29/@41.8879,12.4776,19z',
      { kind: 'place', name: 'Trattoria Da Enzo al 29', coordSource: 'viewport', lat: 41.8879 },
    ],
    [
      'https://www.google.com/maps/@41.8902,12.4922,15z',
      { kind: 'coords', lat: 41.8902, lng: 12.4922, zoom: 15 },
    ],
    [
      'https://www.google.com/maps/search/?api=1&query=47.5951518%2C-122.3316393',
      { kind: 'coords', lat: 47.5951518, coordSource: 'query' },
    ],
    [
      'https://www.google.com/maps/search/?api=1&query=Eiffel+Tower&query_place_id=ChIJLU7jZClu5kcR4PcOOO6p3I0',
      { kind: 'search', name: 'Eiffel Tower', placeId: 'ChIJLU7jZClu5kcR4PcOOO6p3I0' },
    ],
    [
      'https://www.google.com/maps/search/ramen+near+shinjuku/@35.69,139.70,14z',
      { kind: 'search', name: 'ramen near shinjuku' },
    ],
    ['https://maps.google.com/?cid=2950359333223072708', { kind: 'place', cid: '2950359333223072708' }],
    ['https://maps.google.com/?q=41.8902,12.4922', { kind: 'coords', lat: 41.8902 }],
    ['https://maps.google.com/?q=loc:41.8902,12.4922', { kind: 'coords', lng: 12.4922 }],
    ['https://maps.google.com/maps?q=Pantheon', { kind: 'search', name: 'Pantheon' }],
    [
      'https://www.google.com/maps?q=place_id:ChIJrRMgU7ZhLxMRxAOFkC7I8Sg',
      { kind: 'place', placeId: 'ChIJrRMgU7ZhLxMRxAOFkC7I8Sg' },
    ],
    [
      'https://www.google.com/maps/dir/Rome/Orvieto/Florence/@42.8,11.5,8z',
      { kind: 'directions', stops: ['Rome', 'Orvieto', 'Florence'] },
    ],
    [
      'https://www.google.com/maps/dir/?api=1&origin=Paris&destination=Lyon&waypoints=Dijon%7CBeaune',
      { kind: 'directions', stops: ['Paris', 'Dijon', 'Beaune', 'Lyon'] },
    ],
    ['https://www.google.com/maps/@/data=!3m1!4b1!4m3!11m2!2sAbC123_xyz!3e3', { kind: 'list' }],
    ['https://www.google.com/maps/placelists/list/AbC123', { kind: 'list' }],
    ['https://maps.app.goo.gl/Ab12Cd34Ef56Gh78', { kind: 'short' }],
    ['https://goo.gl/maps/AbCdEf', { kind: 'short' }],
    ['https://g.co/kgs/AbCdEf', { kind: 'short' }],
    ['https://share.google/AbCdEf', { kind: 'short' }],
    [
      'https://consent.google.com/ml?continue=https%3A%2F%2Fwww.google.com%2Fmaps%2Fplace%2FLouvre%2F%4048.86%2C2.33%2C17z&gl=FR',
      { kind: 'place', name: 'Louvre' },
    ],
  ])('reads %s', (url, expected) => {
    expect(parseMapsUrl(url)).toMatchObject(expected);
  });

  it('converts degrees, minutes and seconds', () => {
    const ref = parseMapsUrl(
      "https://www.google.com/maps/place/48%C2%B051'30.2%22N+2%C2%B017'40.2%22E/@48.8584,2.2945,17z",
    );
    expect(ref).toMatchObject({ kind: 'coords', coordSource: 'query' });
    expect(ref.lat).toBeCloseTo(48.85839, 4);
    expect(ref.lng).toBeCloseTo(2.2945, 4);
  });

  it.each([
    'https://google.com.evil.example/maps/place/X',
    'https://evilgoogle.com/maps/place/X',
    'https://example.com/maps/@1,2,3z',
    'https://www.google.com/search?q=maps',
    'https://www.google.com/mapsfoo/place/X',
    'https://goo.gl.evil.example/maps/abc',
    'https://evil.example/?u=https://maps.app.goo.gl/abc',
    'https://user@www.google.com/maps/place/X',
    'https://www.google.com:8443/maps/place/X',
    'ftp://www.google.com/maps/place/X',
    'javascript://www.google.com/maps/%0aalert(1)',
    'not a url',
  ])('does not take %s for a maps link', (url) => {
    expect(parseMapsUrl(url).kind).toBe('unknown');
    expect(isGoogleMapsUrl(url)).toBe(false);
  });

  it('survives junk inside a maps link', () => {
    expect(parseMapsUrl('https://www.google.com/maps/place/%E0%A4%A/@999,999,3z')).toMatchObject({
      kind: 'place',
    });
    expect(parseMapsUrl('https://www.google.com/maps/search/?api=1&query=200,500')).toMatchObject({
      kind: 'search',
    });
    const long = parseMapsUrl(`https://www.google.com/maps/place/${'a'.repeat(3000)}`);
    expect(long.name?.length).toBeLessThanOrEqual(200);
  });
});

describe('mapsPage', () => {
  const pageFor = (url: string) => mapsPage(url, parseMapsUrl(url));

  it('turns a place link into a known place', () => {
    expect(pageFor(COLOSSEUM)).toMatchObject({
      via: 'maps_url',
      title: 'Colosseum',
      siteName: 'Google Maps',
      mapsPlace: { name: 'Colosseum', location: { lat: 41.8902102, lng: 12.4922309 } },
    });
  });

  it('does not treat a distant camera as the location', () => {
    expect(pageFor('https://www.google.com/maps/place/Kyoto/@36,138,5z').mapsPlace).toEqual({
      name: 'Kyoto',
      location: undefined,
      placeId: undefined,
    });
    // merely looking at a spot is not a place
    expect(pageFor('https://www.google.com/maps/@36,138,5z').mapsPlace).toBeUndefined();
  });

  it('lists the stops of a route and explains what it cannot read', () => {
    expect(pageFor('https://www.google.com/maps/dir/Rome/41.9,12.5/Orvieto').structured).toEqual([
      { '@type': 'Place', name: 'Rome' },
      { '@type': 'Place', name: 'Orvieto' },
    ]);
    expect(pageFor('https://www.google.com/maps/@/data=!4m3!11m2!2sAbC!3e3').description).toMatch(/Takeout/);
    const nameless = pageFor('https://maps.google.com/?cid=123');
    expect(nameless.mapsPlace).toBeUndefined();
    expect(nameless.description).toMatch(/does not say which place/);
  });
});
