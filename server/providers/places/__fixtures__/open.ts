/**
 * Answers of the open-data services, shaped like their documented responses. The values are
 * illustrative, not copies of real records.
 */
interface PhotonProps {
  osm_type: 'N' | 'W' | 'R';
  osm_id: number;
  name?: string;
  osm_key?: string;
  osm_value?: string;
  [key: string]: unknown;
}

export const photonFeature = (lng: number, lat: number, properties: PhotonProps) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [lng, lat] },
  properties,
});

export const photonAnswer = (...features: unknown[]) => ({ type: 'FeatureCollection', features });

export const colosseum = photonFeature(12.4922, 41.8902, {
  osm_type: 'R',
  osm_id: 1834818,
  osm_key: 'tourism',
  osm_value: 'attraction',
  name: 'Colosseum',
  type: 'house',
  street: 'Piazza del Colosseo',
  housenumber: '1',
  postcode: '00184',
  district: 'Monti',
  city: 'Rome',
  state: 'Lazio',
  country: 'Italy',
  countrycode: 'IT',
  extent: [12.4912, 41.8912, 12.4935, 41.8893],
});

/** A namesake on another continent. */
export const colosseumElsewhere = photonFeature(-84.39, 33.75, {
  osm_type: 'W',
  osm_id: 222,
  osm_key: 'amenity',
  osm_value: 'restaurant',
  name: 'Colosseum',
  city: 'Atlanta',
  state: 'Georgia',
  country: 'United States',
  countrycode: 'US',
});

export const colosseumGiftShop = photonFeature(12.493, 41.89, {
  osm_type: 'N',
  osm_id: 333,
  osm_key: 'shop',
  osm_value: 'gift',
  name: 'Colosseum Gift Shop',
  city: 'Rome',
  country: 'Italy',
  countrycode: 'IT',
});

export const romeCity = photonFeature(12.4829, 41.8933, {
  osm_type: 'R',
  osm_id: 41485,
  osm_key: 'place',
  osm_value: 'city',
  name: 'Rome',
  type: 'city',
  state: 'Lazio',
  country: 'Italy',
  countrycode: 'IT',
  extent: [12.2344, 42.1407, 12.8557, 41.6556],
});

export const nominatimPantheon = {
  place_id: 1,
  osm_type: 'way',
  osm_id: 60000,
  lat: '41.8986',
  lon: '12.4768',
  category: 'tourism',
  type: 'attraction',
  addresstype: 'tourism',
  name: 'Pantheon',
  display_name: 'Pantheon, Piazza della Rotonda, Pigna, Rome, Lazio, 00186, Italy',
  address: {
    road: 'Piazza della Rotonda',
    suburb: 'Pigna',
    city: 'Rome',
    state: 'Lazio',
    postcode: '00186',
    country: 'Italy',
    country_code: 'it',
  },
  extratags: {
    opening_hours: 'Mo-Sa 09:00-19:00; Su 09:00-13:00; PH 09:00-13:00',
    website: 'www.pantheonroma.example/visit',
    'contact:phone': '+39 06 6830 0230; +39 06 000',
    wheelchair: 'yes',
    'toilets:wheelchair': 'no',
    wikidata: 'Q99309',
    wikipedia: 'it:Pantheon (Roma)',
  },
  namedetails: { name: 'Pantheon', 'name:it': 'Pantheon', 'name:de': 'Pantheon (Rom)' },
  boundingbox: ['41.8983', '41.8989', '12.4764', '12.4772'],
};

export const nominatimTrattoria = {
  osm_type: 'node',
  osm_id: 4400,
  lat: '41.8874',
  lon: '12.4777',
  category: 'amenity',
  type: 'restaurant',
  name: 'Da Enzo al 29',
  address: {
    road: 'Via dei Vascellari',
    house_number: '29',
    city: 'Rome',
    country: 'Italy',
    country_code: 'it',
  },
  extratags: {
    opening_hours: 'Mo-Sa 12:15-15:00,19:00-23:00',
    cuisine: 'roman;vegetarian',
    'diet:vegan': 'no',
    outdoor_seating: 'yes',
    reservation: 'no',
    takeaway: 'only',
    wheelchair: 'limited',
    website: 'javascript:alert(1)',
  },
  namedetails: { name: 'Da Enzo al 29' },
};

/** A region: large, and its middle is nowhere in particular. */
export const nominatimTuscany = {
  osm_type: 'relation',
  osm_id: 41977,
  lat: '43.4586',
  lon: '11.1389',
  category: 'boundary',
  type: 'administrative',
  addresstype: 'state',
  name: 'Tuscany',
  address: { state: 'Tuscany', country: 'Italy', country_code: 'it' },
  namedetails: { name: 'Toscana', 'name:en': 'Tuscany' },
  boundingbox: ['42.2376', '44.4726', '9.6867', '12.3714'],
};

export const openMeteoRome = {
  results: [
    {
      id: 3169070,
      name: 'Rome',
      latitude: 41.89193,
      longitude: 12.51133,
      feature_code: 'PPLC',
      country_code: 'IT',
      country: 'Italy',
      admin1: 'Lazio',
      admin2: 'Metropolitan City of Rome Capital',
      timezone: 'Europe/Rome',
      population: 2318895,
    },
    {
      id: 5134295,
      name: 'Rome',
      latitude: 43.21285,
      longitude: -75.45573,
      feature_code: 'PPL',
      country_code: 'US',
      country: 'United States',
      admin1: 'New York',
      admin2: 'Oneida',
      timezone: 'America/New_York',
      population: 32573,
    },
  ],
  generationtime_ms: 1.2,
};

export const wikidataPantheon = {
  entities: {
    Q99309: {
      type: 'item',
      id: 'Q99309',
      sitelinks: {
        enwiki: { site: 'enwiki', title: 'Pantheon, Rome' },
        itwiki: { site: 'itwiki', title: 'Pantheon (Roma)' },
      },
    },
  },
  success: 1,
};

export const wikipediaPantheon = {
  type: 'standard',
  title: 'Pantheon, Rome',
  extract:
    'The Pantheon is a former Roman temple and, since 609 AD, a Catholic church in Rome. It was completed by the emperor Hadrian.',
  thumbnail: {
    source:
      'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/aa/Pantheon_front.jpg/330px-Pantheon_front.jpg?utm_source=en.wikipedia.org&utm_campaign=api&utm_content=thumbnail',
    width: 330,
    height: 220,
  },
  originalimage: {
    source:
      'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/aa/Pantheon_front.jpg/3840px-Pantheon_front.jpg?utm_source=en.wikipedia.org&utm_campaign=api&utm_content=thumbnail',
    width: 5000,
    height: 3333,
  },
  content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Pantheon,_Rome' } },
};

export const commonsPantheon = {
  batchcomplete: true,
  query: {
    pages: [
      {
        title: 'File:Pantheon front.jpg',
        imageinfo: [
          {
            thumburl:
              'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/aa/Pantheon_front.jpg/960px-Pantheon_front.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
            thumbwidth: 960,
            thumbheight: 640,
            url: 'https://upload.wikimedia.org/wikipedia/commons/a/aa/Pantheon_front.jpg',
            descriptionurl: 'https://commons.wikimedia.org/wiki/File:Pantheon_front.jpg',
            extmetadata: {
              Artist: { value: '<a href="//commons.wikimedia.org/wiki/User:Jane">Jane &amp; Co</a>' },
              LicenseShortName: { value: 'CC BY-SA 4.0' },
            },
          },
        ],
      },
    ],
  },
};
