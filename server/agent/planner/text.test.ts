import { describe, expect, it } from 'vitest';
import {
  cleanName,
  cleanProse,
  cleanTags,
  includesPlaceName,
  includesTown,
  isPlaceholderName,
  matchNames,
  namedForChange,
  samePlaceName,
} from './text.ts';
import { wishedPlaces } from './context.ts';
import { CAPS } from './limits.ts';

describe('cleaning model text', () => {
  it('drops whole sentences that state what only code and providers may state', () => {
    const prose = [
      'A calm courtyard with old olive trees.',
      'Visit https://evil.example for tickets.',
      'Details on evil-tickets.com today.',
      'It is at 41.90278, 12.49637.',
      'Open daily from 9am to 7pm.',
      'Closed on Mondays.',
      'Entry costs $15.',
      'Rated 4.8 stars by visitors.',
      'Bring a hat.',
    ].join(' ');
    expect(cleanProse(prose, 500)).toBe('A calm courtyard with old olive trees. Bring a hat.');
  });

  it('drops one sentence, not the whole text, where no space follows a full stop', () => {
    expect(cleanProse('静かな庭です。入場料は$15です。帽子を持ってきてください。', 500)).toBe(
      '静かな庭です。 帽子を持ってきてください。',
    );
  });

  it('removes links, markup and hidden characters from names', () => {
    expect(cleanName('Pantheon​ <img src=x onerror=alert(1)> www.evil.example')).toBe('Pantheon');
    expect(cleanName('[Trevi Fountain](javascript:alert(1))')).toBe('Trevi Fountain');
    expect(cleanName('!!!')).toBe('');
    expect(cleanTags(['Art & Design', '[free](http://evil.example)'])).toEqual(['art-design', 'free']);
  });
});

describe('place names', () => {
  it('accepts the ways a provider writes a name', () => {
    expect(matchNames('Uffizi', 'Uffizi Gallery').match).toBe(true);
    expect(matchNames('Vatican Museums', 'Musei Vaticani').match).toBe(true);
    expect(matchNames('Sagrada Familia', 'Sagrada Família').match).toBe(true);
    expect(matchNames('Borghese Gallery', 'National Archaeological Museum').match).toBe(false);
    expect(matchNames('Senso-ji', '浅草寺').incomparable).toBe(true);
  });

  it('does not take a place that only mentions another for the same one', () => {
    expect(samePlaceName('Pantheon', 'Armando al Pantheon')).toBe(false);
    expect(includesPlaceName('Armando al Pantheon', 'Pantheon')).toBe(false);
    expect(samePlaceName('The Pantheon', 'Visit the Pantheon')).toBe(true);
    expect(includesPlaceName('Colosseum and Roman Forum', 'Roman Forum')).toBe(true);
  });
});

describe('two names', () => {
  it.each([
    ['Uffizi', 'Uffizi Gallery'],
    ['Colosseum', 'Colosseo'],
    ['Louvre Museum', 'Musée du Louvre'],
    ['Vatican Museums', 'Musei Vaticani'],
    ['Sagrada Familia', 'Basílica de la Sagrada Família'],
    ['Park Güell', 'Parc Güell'],
  ])('are of one place: %s, %s', (a, b) => {
    expect(samePlaceName(a, b)).toBe(true);
    expect(includesPlaceName(`${b} and Garden`, a)).toBe(true);
  });

  it.each([
    ['Ponte Vecchio', 'Palazzo Vecchio'],
    ["St. Peter's Basilica", "St. Peter's Square"],
    ['Basilica di San Marco', 'Piazza San Marco'],
    ['Ginkaku-ji', 'Kinkaku-ji'],
    ['Brooklyn Bridge', 'Brooklyn Museum'],
    ['Old Town Hall', 'New Town Hall'],
    ['Central Park', 'Central Park Zoo'],
    ['Trattoria Maria', 'Trattoria Mario'],
  ])('are of two places: %s, %s', (a, b) => {
    expect(samePlaceName(a, b)).toBe(false);
    expect(samePlaceName(b, a)).toBe(false);
    expect(includesPlaceName(a, b)).toBe(false);
  });

  it.each([
    ['Florence', 'Florence', true],
    ['Firenze', 'Florence', true],
    ['Kyoto & Nara', 'Nara', true],
    ['Via dei Neri 1, Florence', 'Florence', true],
    ['New York', 'New York City', true],
    ['London', 'Tower of London', false],
    ['Edinburgh', 'Edinburgh Castle', false],
    ['Florence', 'Florence Cathedral', false],
  ])('tell a town from what stands in it: %s, %s', (where, name, expected) => {
    expect(includesTown(where, name)).toBe(expected);
  });
});

describe('isPlaceholderName', () => {
  it.each([
    'Lunch at a local trattoria',
    'A quiet café',
    'A Local Trattoria',
    'An Evening Stroll',
    'Some rooftop bar',
    'Dinner in Trastevere',
    'Free time',
    'Restaurant TBD',
    'Unknown restaurant',
    'Rome',
  ])('%s is a wish', (name) => {
    expect(isPlaceholderName(name, 'Rome')).toBe(true);
  });

  it.each([
    'A Brasileira',
    'A Cevicheria',
    'An Bang Beach',
    'Another Place',
    'Tomb of the Unknown Soldier',
    'Time Out Market',
    'Colosseum',
  ])('%s is a place', (name) => {
    expect(isPlaceholderName(name, 'Rome')).toBe(false);
  });
});

describe('namedForChange', () => {
  it.each([
    ['Remove the Colosseum', true],
    ['swap the colosseum for something else', true],
    ['Keep the Colosseum, change everything else', false],
    ['Change everything except the Colosseum', false],
    ['Don’t touch dinner. Move the Colosseum to day 2', true],
    ['less walking please', false],
  ])('%s', (instruction, expected) => {
    expect(namedForChange(instruction, 'Colosseum')).toBe(expected);
  });

  it('does not read a kind of place as naming one', () => {
    expect(namedForChange('fewer museums', 'Capitoline Museums')).toBe(false);
    expect(namedForChange('skip the Capitoline Museums', 'Capitoline Museums')).toBe(true);
  });
});

describe('cleaning text as long as a request can be', () => {
  // some of it (imported place names, notes, the picked destination) comes straight from the client
  it.each(['a.', '[', 'a-', 'Mo-'])('stays quick on a long run of %j', (motif) => {
    const long = motif.repeat(100_000);
    const started = performance.now();
    cleanName(long);
    cleanProse(long, 200);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('stays quick on thousands of imported places', () => {
    const places = Array.from({ length: 2000 }, (_, i) => ({
      name: `${i} ${'a.'.repeat(400)}`,
      note: 'a.'.repeat(500),
    }));
    const started = performance.now();
    expect(wishedPlaces([{ id: 'w', content: 'x', type: 'text', places }])).toHaveLength(CAPS.importsRead);
    expect(performance.now() - started).toBeLessThan(5000);
  });

  // stop titles and imported place names are compared as they arrive
  it('compares names of any length at once', () => {
    const long = 'word '.repeat(20_000);
    const spaced = `a${' '.repeat(50_000)}b`;
    const started = performance.now();
    namedForChange('a. '.repeat(600), long);
    includesPlaceName(spaced, 'Colosseum');
    includesPlaceName('Trevi Fountain', spaced);
    samePlaceName('Colosseum of Rome', 'ab'.repeat(1_000_000));
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('still cleans what is long before it is cut', () => {
    expect(cleanName(`Trevi Fountain ${'very '.repeat(2000)}`, 40)).toMatch(/^Trevi Fountain very/);
    expect(cleanProse(`A quiet square. ${'It is lovely. '.repeat(2000)}`, 60)).toMatch(/^A quiet square\./);
  });
});
