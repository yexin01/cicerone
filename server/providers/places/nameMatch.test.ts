import { describe, expect, it } from 'vitest';
import { bestSimilarity, nameSimilarity, normalizeName, SAME_PLACE } from './nameMatch.ts';

describe('normalizeName', () => {
  it('drops accents, case and punctuation', () => {
    expect(normalizeName("  L'Antica Pizzería — da MICHELE's! ")).toBe('l antica pizzeria da micheles');
    expect(normalizeName('Straße ŁÓDŹ Ærø')).toBe('strasse lodz aero');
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
    ['Time Out Market', 'Time Out Market Lisboa'],
    ['浅草寺', '浅草寺'],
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
  ])('rejects %s ~ %s', (a, b) => {
    expect(nameSimilarity(a, b)).toBeLessThan(SAME_PLACE);
    expect(nameSimilarity(b, a)).toBeLessThan(SAME_PLACE);
  });

  it('takes the best of several names', () => {
    expect(bestSimilarity('Sensoji', ['浅草寺', undefined, 'Sensō-ji'])).toBe(1);
    expect(bestSimilarity('Sensoji', [])).toBe(0);
  });
});
