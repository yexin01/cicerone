import { describe, expect, it } from 'vitest';
import {
  cleanName,
  cleanProse,
  cleanTags,
  includesPlaceName,
  matchNames,
  namedForChange,
  samePlaceName,
} from './text.ts';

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
