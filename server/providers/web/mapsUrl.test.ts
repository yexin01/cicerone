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
      { kind: 'directions', stops: [{ name: 'Rome' }, { name: 'Orvieto' }, { name: 'Florence' }] },
    ],
    [
      'https://www.google.com/maps/dir/?api=1&origin=Paris&destination=Lyon&waypoints=Dijon%7CBeaune',
      {
        kind: 'directions',
        stops: [{ name: 'Paris' }, { name: 'Dijon' }, { name: 'Beaune' }, { name: 'Lyon' }],
      },
    ],
    ['https://www.google.com/maps/@/data=!3m1!4b1!4m3!11m2!2sAbC123_xyz!3e3', { kind: 'list' }],
    ['https://www.google.com/maps/placelists/list/AbC123', { kind: 'list' }],
    ['https://maps.app.goo.gl/Ab12Cd34Ef56Gh78', { kind: 'short' }],
    ['https://goo.gl/maps/AbCdEf', { kind: 'short' }],
    ['https://g.co/kgs/AbCdEf', { kind: 'short' }],
    ['https://share.google/AbCdEf', { kind: 'short' }],
    // what the app's short links lead to: a name with its address and Google's id of the place
    [
      'https://maps.google.com?q=Trattoria+Da+Enzo+al+29,+Via+dei+Vascellari,+29,+00153+Roma+RM,+Italy&ftid=0x132f61b6532013ad:0x28f1c82e908503c4&entry=gps&g_st=ic',
      {
        kind: 'search',
        name: 'Trattoria Da Enzo al 29',
        address: 'Via dei Vascellari, 29, 00153 Roma RM, Italy',
        coordSource: 'feature',
        cid: '2950359333223072708',
      },
    ],
    [
      'https://www.google.com/maps/place/Colosseum,+Piazza+del+Colosseo,+1,+00184+Roma+RM/data=!4m2!3m1!1s0x132f61b6532013ad:0x28f1c82e908503c4?utm_source=mstt_1&entry=gps',
      { kind: 'place', name: 'Colosseum', coordSource: 'feature' },
    ],
    // a dropped pin shared from the app
    [
      'https://www.google.com/maps/place/20.404420,78.121906/data=!4m6!3m5!1s0!7e2!8m2!3d20.4044204!4d78.1219059?entry=gps',
      { kind: 'coords', name: undefined, lat: 20.4044204, coordSource: 'pin' },
    ],
    [
      'https://maps.google.com/?q=41.8902,12.4922(Meeting+point)',
      { kind: 'coords', name: 'Meeting point', lat: 41.8902 },
    ],
    // opened from inside a saved list: the place, not the list
    [
      'https://www.google.com/maps/place/Senso-ji/@35.7147,139.7966,17z/data=!4m9!1m3!11m2!2sAbC_12!3e2!3m4!1s0x60188ec1a4463df1:0x6c0d289a8292810d!8m2!3d35.7147651!4d139.7966553',
      { kind: 'place', name: 'Senso-ji', lat: 35.7147651, coordSource: 'pin' },
    ],
    // where the map was looking, never the place
    ['https://maps.google.com/?ll=41.9,12.5&z=17', { kind: 'coords', coordSource: 'viewport', zoom: 17 }],
    [
      'https://www.google.com/maps/@?api=1&map_action=map&center=-33.712206,150.311941&zoom=12',
      { kind: 'coords', coordSource: 'viewport', zoom: 12 },
    ],
    ['https://maps.google.com/?q=Da+Enzo&ll=41.9,12.5&z=17', { name: 'Da Enzo', coordSource: 'viewport' }],
    // satellite views give meters, a view of a continent is no place
    ['https://www.google.com/maps/place/Petra/@30.3,35.4,946m/', { name: 'Petra', zoom: 17 }],
    ['https://www.google.com/maps/place/Matool/@32.7,22.1,5205615m/', { name: 'Matool', zoom: 5 }],
    [
      'https://www.google.com/maps/d/u/0/viewer?mid=1hkF1issn0oVQDeN4BIrBPp5b5Ek&ll=43.85,141.54&z=17',
      { kind: 'custom_map' },
    ],
    // shared from Google Search
    [
      'https://www.google.com/search?sca_esv=1&kgmid=/m/0d5qx&hl=en&q=Trevi+Fountain',
      { kind: 'search', name: 'Trevi Fountain' },
    ],
    [
      'https://consent.google.com/ml?continue=https%3A%2F%2Fwww.google.com%2Fmaps%2Fplace%2FLouvre%2F%4048.86%2C2.33%2C17z&gl=FR',
      { kind: 'place', name: 'Louvre' },
    ],
  ])('reads %s', (url, expected) => {
    expect(parseMapsUrl(url)).toMatchObject(expected);
  });

  it('knows where each stop of a route is when the link says so', () => {
    const { stops } = parseMapsUrl(
      'https://www.google.com/maps/dir/My+location/Louvre+Museum,+Paris/48.85,2.35/Notre-Dame/@48.85,2.3,14z/data=!3m1!4b1' +
        '!4m16!4m15!1m1!4e1!1m5!1m1!1s0x47e671d877937b0f:0xb975fcfa192f84d4!2m2!1d2.337644!2d48.8606111!1m0!1m5!1m1!1s0x47e671e19ff53a01:0x36401da7abfa068d!2m2!1d2.3499021!2d48.8529682!3e2',
    );
    expect(stops).toEqual([
      { name: 'Louvre Museum', address: 'Paris', location: { lat: 48.8606111, lng: 2.337644 } },
      { name: 'Notre-Dame', address: undefined, location: { lat: 48.8529682, lng: 2.3499021 } },
    ]);
    // an encoding that does not line up with the names is not used: a wrong position is worse than none
    expect(
      parseMapsUrl(
        'https://www.google.com/maps/dir/Rome/Orvieto/data=!4m8!4m7!1m5!1m1!1s0x1:0x2!2m2!1d12.5!2d41.9',
      ).stops,
    ).toEqual([
      { name: 'Rome', address: undefined, location: undefined },
      { name: 'Orvieto', address: undefined, location: undefined },
    ]);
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
    // merely looking at a spot is not a place, however close
    for (const view of ['@36,138,5z', '@41.8902,12.4922,18z', '?ll=41.89,12.49&z=18']) {
      const page = pageFor(`https://www.google.com/maps/${view}`);
      expect(page.mapsPlace).toBeUndefined();
      expect(page.description).toMatch(/does not say which place/);
    }
    // a marker is one, even without a name
    expect(
      pageFor('https://www.google.com/maps/place//@41.8,12.4,9z/data=!3d41.89!4d12.49').mapsPlace,
    ).toEqual({
      name: undefined,
      location: { lat: 41.89, lng: 12.49 },
      placeId: undefined,
    });
  });

  it('lists the stops of a route and explains what it cannot read', () => {
    expect(pageFor('https://www.google.com/maps/dir/Rome/41.9,12.5/Orvieto').text).toBe('Rome\nOrvieto');
    expect(pageFor('https://www.google.com/maps/d/viewer?mid=1AbC&ll=1,2&z=9').description).toMatch(/KML/);
    expect(pageFor('https://www.google.com/maps/@/data=!4m3!11m2!2sAbC!3e3').description).toMatch(/Takeout/);
    const nameless = pageFor('https://maps.google.com/?cid=123');
    expect(nameless.mapsPlace).toBeUndefined();
    expect(nameless.description).toMatch(/does not say which place/);
  });
});
