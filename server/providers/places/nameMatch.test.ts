import { describe, expect, it } from 'vitest';
import {
  closestName,
  isCalled,
  isNamedIn,
  nameSimilarity,
  normalizeName,
  SAME_NAME,
  SAME_PLACE,
  tellingWords,
} from './nameMatch.ts';

describe('normalizeName', () => {
  it('drops accents, case and punctuation', () => {
    expect(normalizeName("  L'Antica Pizzería — da MICHELE's! ")).toBe('l antica pizzeria da micheles');
    expect(normalizeName('Straße ŁÓDŹ Ærø')).toBe('strasse lodz aero');
  });

  it('keeps what tells words apart in other scripts', () => {
    // two palaces of Seoul, a department store and a word of the same signs without their marks
    expect(normalizeName('창덕궁')).not.toBe(normalizeName('창경궁'));
    expect(normalizeName('ガスト')).not.toBe(normalizeName('カスト'));
    expect(normalizeName('วัดโพธิ์')).toBe('วัดโพธิ์'.normalize('NFC'));
    expect(normalizeName('Ａｓａｋｕｓａ')).toBe('asakusa');
  });
});

describe('nameSimilarity', () => {
  it.each([
    ['Colosseum', 'Colosseum'],
    ['Colosseum', 'Colosseo'],
    ['Uffizi Gallery', 'Gallerie degli Uffizi'],
    ['Trevi Fountain', 'Fontana di Trevi'],
    ['Da Enzo al 29', 'Trattoria Da Enzo al 29'],
    ['Lunch at Da Enzo al 29', 'Da Enzo al 29'],
    ['Visit the Colosseum', 'Colosseum'],
    ['Louvre', 'Musée du Louvre'],
    ['Park Guell', 'Park Güell'],
    ['Sensoji', 'Sensō-ji'],
    ['Sensoji Temple', 'Sensō-ji'],
    ['Hotel Sole', 'Albergo del Sole'],
    ['Roman Forum', 'Forum Romanum'],
    ['Da Michele', "L'Antica Pizzeria da Michele"],
    ['Roscioli', 'Antico Forno Roscioli'],
    ['浅草寺', '浅草寺'],
    ['Church of San Lorenzo', 'Basilica di San Lorenzo'],
    ['Pitti Palace', 'Palazzo Pitti'],
    ['Vatican Museums', 'Musei Vaticani'],
    ['Charles Bridge', 'Charles Bridge'],
    // where a church stands is not what it is
    ['San Miniato al Monte', 'Basilica di San Miniato al Monte'],
    ['Santa Maria in Via', 'Chiesa di Santa Maria in Via'],
  ])('accepts %s ~ %s', (a, b) => {
    expect(nameSimilarity(a, b)).toBeGreaterThanOrEqual(SAME_PLACE);
    expect(nameSimilarity(b, a)).toBeGreaterThanOrEqual(SAME_PLACE);
  });

  it.each([
    ['Colosseum', 'Colosseum Gift Shop'],
    ['Colosseum', 'Colosseo (metro station)'],
    ['Museum of Rome', 'Hotel Roma'],
    ['Da Enzo al 29', 'Via Enzo Ferrari'],
    ['Galleria Borghese', 'Villa Borghese'],
    ['Tate Modern', 'Tate Britain'],
    ["Castel Sant'Angelo", "Ponte Sant'Angelo"],
    ['Trattoria Mario', 'Trattoria Maria'],
    ['Cafe Central', 'Central Park'],
    ['Roma', 'Rosa Bar'],
    ['Colosseum', ''],
    ['', ''],
    ['British Museum', 'British Library'],
    ['Kinkaku-ji', 'Ginkaku-ji'],
    ['Colosseum', 'Hotel Colosseum'],
    ['Old Town Hall', 'New Town Hall'],
    ['Central Park', 'Central Park Zoo'],
    ["Castel Sant'Angelo", "Ponte di Castel Sant'Angelo"],
    ['Lunet I', 'Lunet IV'],
    ['Pier 39', 'Pier 7'],
    ['창덕궁', '창경궁'],
  ])('rejects %s ~ %s', (a, b) => {
    expect(nameSimilarity(a, b)).toBeLessThan(SAME_PLACE);
    expect(nameSimilarity(b, a)).toBeLessThan(SAME_PLACE);
  });

  it('forgives a slip in the kind of place', () => {
    expect(nameSimilarity('Vatican Musuem', 'Vatican Museums')).toBeGreaterThanOrEqual(SAME_PLACE);
  });

  it('lets an official name say more, but not less than was asked for', () => {
    expect(nameSimilarity('Time Out Market', 'Time Out Market Lisboa')).toBeGreaterThanOrEqual(SAME_PLACE);
    expect(nameSimilarity('Key West', 'West')).toBeLessThan(SAME_PLACE);
    expect(nameSimilarity('Bakery of the Three Brothers', 'Three')).toBeLessThan(SAME_PLACE);
  });

  it('does not take the town for a part of the name', () => {
    const areas = ['Milan', 'Lombardy', 'Italy'];
    expect(nameSimilarity('Milan Cathedral', 'Duomo di Milano', { areas })).toBeGreaterThanOrEqual(SAME_NAME);
    expect(
      nameSimilarity('Time Out Market Lisbon', 'Time Out Market', { areas: ['Lisbon'] }),
    ).toBeGreaterThan(SAME_NAME);
    expect(nameSimilarity('Florence Cathedral', 'Duomo di Firenze', { areas: ['Florence'] })).toBeGreaterThan(
      SAME_NAME,
    );
    expect(nameSimilarity('Museum of Rome', 'Museo di Roma')).toBeGreaterThan(SAME_NAME);
    // "the cathedral" is not any church that has a name of its own
    expect(nameSimilarity('Milan Cathedral', 'Duomo di Prato', { areas })).toBeLessThan(SAME_PLACE);
  });

  it('listens to what the map says a place is', () => {
    const score = (wanted: string, found: string, ...types: string[]) =>
      nameSimilarity(wanted, found, { types });
    expect(score('Pantheon Church', 'Pantheon', 'church')).toBeGreaterThanOrEqual(SAME_PLACE);
    expect(score('Senso-ji Temple', 'Sensō-ji', 'church')).toBeGreaterThanOrEqual(SAME_PLACE);
    expect(score('Chora Church', 'Chora', 'museum')).toBeGreaterThanOrEqual(SAME_PLACE);
    expect(score('Hotel Artemide', 'Artemide', 'restaurant')).toBeLessThan(SAME_PLACE);
    expect(score('Ristorante Colosseo', 'Colosseo', 'attraction')).toBeLessThan(SAME_PLACE);
    // called after the square it stands on, without saying that it is a hotel
    expect(score('Navona', 'Navona', 'hotel')).toBe(1);
    expect(score('Navona', 'Relais Navona', 'hotel')).toBeLessThan(SAME_PLACE);
  });

  it('knows a sight by either of its two names', () => {
    for (const name of ['Casa Milà', 'La Pedrera']) {
      expect(nameSimilarity(name, 'La Pedrera - Casa Milà')).toBeGreaterThanOrEqual(SAME_NAME);
    }
    // of a business the second part says where it is, and what stands in brackets is a remark
    const business = { isBusiness: true };
    expect(nameSimilarity('Grand Bazaar', 'Adonis Exchange – Grand Bazaar', business)).toBeLessThan(
      SAME_PLACE,
    );
    expect(nameSimilarity('Grand Bazaar', 'Hotel Adonis - Grand Bazaar')).toBeLessThan(SAME_PLACE);
    expect(nameSimilarity('Kapalıçarşı', 'Rubi Hanı (Kapalıçarşı)')).toBeLessThan(SAME_NAME);
    expect(nameSimilarity('Rubi Hanı', 'Rubi Hanı (Kapalıçarşı)')).toBeGreaterThanOrEqual(SAME_NAME);
  });

  it.each([
    ['Lycabettus Hill', 'Mount Lycabettus'],
    ['Catacombs of San Callisto', 'Catacombe di San Callisto'],
    ['Baptistery of San Giovanni', 'Battistero di San Giovanni'],
    ['Istiklal Street', 'İstiklal Caddesi'],
    ['Barceloneta Beach', 'Platja de la Barceloneta'],
  ])('compares kinds across languages: %s ~ %s', (a, b) => {
    expect(nameSimilarity(a, b)).toBeGreaterThanOrEqual(SAME_NAME);
  });

  it('tells which of several names comes closest', () => {
    const names = ['Miffy Museum', undefined, 'Nijntjemuseum'];
    expect(closestName('Nijntjemuseum', names)).toEqual({ name: 'Nijntjemuseum', score: 1 });
    expect(closestName('Sensoji', [])).toEqual({ score: 0 });
  });
});

it('hears what a place is called', () => {
  expect(isCalled('Gare du Nord', 'station')).toBe(true);
  expect(isCalled('Santa Maria Novella', 'station')).toBe(false);
});

describe('tellingWords', () => {
  it.each([
    ['Pitti Palace', 'pitti'],
    ['Mount Lycabettus', 'lycabettus'],
    ['Church of San Miniato al Monte', 'san miniato'],
    // nothing is left that a map in another language would have as well
    ['Pantheon', undefined],
    ['The Royal Palace', undefined],
    ['Florence Cathedral', undefined],
  ])('are what is left of "%s" without its kind and its town', (name, telling) => {
    expect(tellingWords(name, ['Florence', undefined])).toBe(telling);
  });
});

describe('isNamedIn', () => {
  it.each([
    ['Colosseo di notte', 'Colosseum'],
    ['コロッセオ (Colosseum)', 'Colosseum'],
    ['Vatican Museums and Sistine Chapel', 'Vatican Museums'],
    ['Morning stroll through Villa Borghese', 'Villa Borghese'],
    ['Guided tour of the Sagrada Família', 'Basílica de la Sagrada Família'],
    ['Skip-the-line visit to the Uffizi', 'Uffizi Gallery'],
    ['Photo stop at Ponte Vecchio', 'Ponte Vecchio'],
    ["Coffee at Sant'Eustachio", "Sant'Eustachio Il Caffè"],
  ])('finds the place in a title that says more: %s', (title, place) => {
    expect(isNamedIn(title, place)).toBe(true);
  });

  it.each([
    ['Lunch', 'Colosseum'],
    ['Tower of London', 'Tower Bridge'],
    ['Trattoria Maria', 'Trattoria Mario'],
    ['New Town Hall', 'Old Town Hall'],
    ['Hotel Colosseum', 'Colosseum'],
    ['Colosseum Gift Shop', 'Colosseum'],
    ['Coffee near the Pantheon', 'Pantheon'],
    ['Central Park Zoo', 'Central Park'],
  ])('does not take another place for it: %s is not %s', (title, place) => {
    expect(isNamedIn(title, place)).toBe(false);
  });
});
