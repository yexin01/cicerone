/** Answers of the Places API (New), shaped like the documented responses. Values are made up. */

export const COLOSSEUM_ID = 'ChIJrRMgU7ZhLxMRxAOFkC7I8Sg';
export const OTHER_ID = 'ChIJ1111111111111111111111';

export const searchIds = { places: [{ id: COLOSSEUM_ID }, { id: OTHER_ID }] };

/**
 * A place with everything filled in. The `reference` tests answer a location request with this on
 * purpose: none of it may appear in what we return.
 */
export const fullPlace = {
  id: COLOSSEUM_ID,
  location: { latitude: 41.8902102, longitude: 12.4922309 },
  displayName: { text: 'SECRET Colosseum', languageCode: 'en' },
  formattedAddress: 'SECRET Piazza del Colosseo, 1, 00184 Roma RM, Italy',
  types: ['tourist_attraction', 'historical_landmark'],
  primaryType: 'historical_landmark',
  primaryTypeDisplayName: { text: 'SECRET Historical landmark' },
  businessStatus: 'OPERATIONAL',
  googleMapsUri: 'https://maps.google.com/?cid=SECRET',
  rating: 4.7,
  userRatingCount: 400000,
  priceLevel: 'PRICE_LEVEL_MODERATE',
  timeZone: { id: 'Europe/Rome' },
  utcOffsetMinutes: 60,
  regularOpeningHours: {
    openNow: true,
    periods: [1, 2, 3, 4, 5, 6, 0].map((day) => ({
      open: { day, hour: 9, minute: 0 },
      close: { day, hour: 19, minute: 15 },
    })),
    weekdayDescriptions: ['SECRET Monday: 9:00 AM – 7:15 PM'],
  },
  currentOpeningHours: {
    openNow: false,
    periods: [{ open: { day: 2, hour: 10, minute: 0 }, close: { day: 2, hour: 14, minute: 0 } }],
    weekdayDescriptions: ['SECRET holiday week'],
  },
  photos: [
    {
      name: `places/${COLOSSEUM_ID}/photos/AeXaMPLe_Photo-1`,
      widthPx: 4000,
      heightPx: 3000,
      authorAttributions: [
        { displayName: 'SECRET Ada', uri: '//maps.google.com/maps/contrib/1', photoUri: '//lh3/x' },
      ],
    },
  ],
  websiteUri: 'https://colosseo.example/SECRET',
  internationalPhoneNumber: '+39 06 SECRET',
  nationalPhoneNumber: '06 SECRET',
  accessibilityOptions: { wheelchairAccessibleEntrance: true, wheelchairAccessibleRestroom: false },
  editorialSummary: { text: 'SECRET Ancient amphitheatre.' },
  reviewSummary: {
    text: { text: 'SECRET Visitors praise the scale.' },
    disclosureText: { text: 'Summarized with Gemini' },
    flagContentUri: 'https://www.google.com/local/review/rap/report?postId=1',
  },
  goodForChildren: true,
  restroom: false,
  attributions: [{ provider: 'Listing data by Example', providerUri: 'https://example.com' }],
};

export const autocompleteAnswer = {
  suggestions: [
    {
      placePrediction: {
        place: 'places/ChIJu46S-ZZhLxMROG5lkwZ3D7k',
        placeId: 'ChIJu46S-ZZhLxMROG5lkwZ3D7k',
        text: { text: 'Rome, Metropolitan City of Rome Capital, Italy' },
        structuredFormat: {
          mainText: { text: 'Rome' },
          secondaryText: { text: 'Metropolitan City of Rome Capital, Italy' },
        },
        types: ['locality', 'political'],
      },
    },
    { queryPrediction: { text: { text: 'rome hotels' } } },
  ],
};

export const photoMedia = {
  name: `places/${COLOSSEUM_ID}/photos/AeXaMPLe_Photo-1/media`,
  photoUri: 'https://lh3.googleusercontent.com/place-photos/AJnk2cz=s800',
};
