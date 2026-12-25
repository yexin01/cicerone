/**
 * A trip as the v1 prototype saved it: model-written JSON plus the fields the client added, with the
 * usual untidiness (transport strings, a currency symbol, form-default logistics times).
 */
export const v1Trip = {
  id: '1716500000000',
  destination: 'Rome',
  title: 'Roman Holiday',
  totalBudget: 1500,
  currency: '€',
  startDate: '2026-06-01',
  durationDays: 2,
  travelers: 2,
  interests: ['Food & Dining', 'History & Culture'],
  logistics: {
    arrival: { type: 'flight', location: 'FCO', time: '10:00', address: '' },
    departure: { type: 'flight', location: '', time: '18:00', address: '' },
    accommodation: { name: 'Hotel Santa Maria', address: 'Vicolo del Piede 2, Trastevere' },
  },
  wishlist: [
    {
      id: '1716400000000',
      content: 'https://www.tiktok.com/@someone/video/1',
      type: 'url',
      analysis: { possibleName: 'Giardino degli Aranci', summary: 'Sunset view', tags: ['View'] },
    },
  ],
  days: [
    {
      date: '2026-06-01',
      dayNumber: 1,
      activities: [
        {
          id: 'a1',
          time: '12:00',
          title: 'Colosseum',
          description: 'Amphitheatre',
          location: 'Piazza del Colosseo',
          coordinates: { lat: 41.8902, lng: 12.4922 },
          type: 'culture',
          durationMinutes: 120,
          estimatedCost: 36,
          priceDetail: { category: 'paid', amount: 36, currency: '€', bookingLink: 'https://example.com/t' },
          isLocked: false,
          feedback: 'like',
          userNotes: '',
          transportToNext: 'Walk: 15m (Free) | Uber: 5m ($12) | Metro: 10m ($2)',
          selectedTransport: 'Uber: 5m ($12)',
          googleMapsUrl: 'https://maps.google.com/?q=Colosseum',
        },
        {
          id: 'a2',
          time: '14:30',
          title: 'Lunch in Monti',
          description: '',
          location: 'Monti',
          type: 'food',
          durationMinutes: 75,
          estimatedCost: 50,
          isLocked: true,
          feedback: 'neutral',
          transportToNext: 'End of Day',
        },
      ],
    },
    {
      date: '2026-06-02',
      dayNumber: 2,
      activities: [
        {
          id: 'b1',
          time: '09:00',
          title: 'Vatican Museums',
          description: '',
          location: 'Vatican City',
          type: 'culture',
          durationMinutes: 180,
          estimatedCost: 40,
          isLocked: false,
          feedback: 'neutral',
        },
      ],
    },
  ],
};
