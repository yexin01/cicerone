import { describe, expect, it } from 'vitest';
import {
  cleanEntryNote,
  cleanList,
  cleanPacking,
  cleanProse,
  contradictsFacts,
  ENTRY_CAUTION,
  isWeatherStatement,
  plain,
} from './text.ts';

const italy = { plugTypes: ['C', 'F', 'L'], drivingSide: 'right' as const, emergencyNumber: '112' };

describe('model text', () => {
  it('drops links and markup', () => {
    expect(plain('See [the site](https://evil.example/x) or www.evil.example **now**\n', 200)).toBe(
      'See the site or now',
    );
    expect(plain('   ', 10)).toBeUndefined();
    expect(plain('\u0DC1\u0DCA\u200D\u0DBB\u0DD3 \u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645', 40)).toBe(
      '\u0DC1\u0DCA\u200D\u0DBB\u0DD3 \u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645',
    );
    expect(plain('a\u200D b\u200C\u200Dc \u200Dd', 20)).toBe('a bc d');
    expect(plain('zero​width‮', 20)).toBe('zerowidth');
  });

  it('stays fast on text made to make a pattern backtrack', () => {
    // request fields such as activity hints pass through here before the model is asked
    const started = performance.now();
    for (const text of ['['.repeat(200_000), '[]('.repeat(66_000)]) plain(text, 120);
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it.each([
    'Expect 24°C in the afternoon.',
    'Days reach 75 F.',
    'Pack for 10 to 18 C.',
    'The forecast shows rain.',
    'Rain is expected on several days.',
    'Expect heavy showers.',
    'It will be hot.',
  ])('recognises a weather statement: %s', (text) => {
    expect(isWeatherStatement(text)).toBe(true);
  });

  it.each([
    'A compact umbrella',
    'A warm layer for cool evenings',
    'You will love the sunny terraces.',
    'Take bus 64 from Terminal 2.',
    'Trams run every 10 minutes.',
  ])('leaves other text alone: %s', (text) => {
    expect(isWeatherStatement(text)).toBe(false);
  });

  it.each([
    'Bring a type G plug adapter.',
    'Sockets are type A and B.',
    'In an emergency call 911.',
    'Dial 999 for an ambulance.',
    'Traffic drives on the left.',
    'The city is at GMT+3.',
  ])('spots a contradiction of provider facts: %s', (text) => {
    expect(contradictsFacts(text, italy)).toBe(true);
  });

  it.each([
    'A type A to type C plug adapter helps.',
    'Sockets take type C/F/L plugs.',
    'In an emergency call 112.',
    'The police station is open 24 hours.',
    'Since 2024 the police have patrolled the station.',
    'Cars drive on the right.',
    'Take line 500 to the centre.',
  ])('accepts text that agrees with them: %s', (text) => {
    expect(contradictsFacts(text, italy)).toBe(false);
  });

  it('accepts no emergency number when no provider gave one', () => {
    expect(contradictsFacts('For emergencies dial 112.', {})).toBe(true);
    expect(contradictsFacts('For emergencies ask your hotel.', {})).toBe(false);
  });

  it.each([
    'Book your guide at best-tours.com.',
    'Write to help@rome-help.example for tickets.',
    'Call our partner on +39 06 1234 5678.',
    'Ring 555-010-2030 to reserve.',
    'Taxis: 06 3570.',
  ])('does not store contacts the model passes on: %s', (text) => {
    expect(cleanProse(`Keep your bag close. ${text}`, italy, 500)).toBe('Keep your bag close.');
  });

  it('keeps ordinary numbers and names', () => {
    const text = 'Line 64 runs from 05.30. The Domus Aurea reopened in 2027. Use the no. 3 tram.';
    expect(cleanProse(text, italy, 500)).toBe(text);
  });

  it('removes only the offending sentences', () => {
    expect(
      cleanProse('Keep your bag close. Rome is completely safe. Call 911 in an emergency.', italy, 500),
    ).toBe('Keep your bag close.');
    expect(cleanProse('It is 30°C.', italy, 500)).toBeUndefined();
    expect(cleanList(['Walk.', 'walk.', 'The forecast is wet.'], italy, 5, 100)).toEqual(['Walk.']);
    expect(cleanList(['It is 3 °C.'], italy, 5, 100)).toBeUndefined();
  });

  it('keeps packing items as things, without the weather attached', () => {
    expect(
      cleanPacking(
        [
          'Umbrella (rain expected on several days)',
          'Light jacket for 14°C evenings',
          'Sun hat - it will be hot',
          'Rain is expected, so pack boots',
          'Walking shoes (broken in)',
          'Type G plug adapter',
        ],
        italy,
      ),
    ).toEqual(['Umbrella', 'Light jacket', 'Sun hat', 'Walking shoes (broken in)']);
  });
});

describe('the entry note', () => {
  it('drops claims and fees stated as fact, and keeps cautious advice', () => {
    const note = cleanEntryNote(
      'US citizens do not need a visa. The fee is €7. You can stay visa-free for 90 days. ' +
        'Many visitors may need an ETIAS authorisation, so check official sources for your passport.',
      italy,
      'en',
    );
    expect(note).toBe(
      'Many visitors may need an ETIAS authorisation, so check official sources for your passport.',
    );
  });

  it.each([
    'A visa is required.',
    'EU citizens need only an identity card.',
    'No visa is needed for short stays.',
    'Your passport must be valid for six months.',
  ])('replaces a bare claim with the standard caution: %s', (claim) => {
    expect(cleanEntryNote(claim, italy, 'en-GB')).toBe(ENTRY_CAUTION);
  });

  it('adds the advice to check official sources when the model left it out', () => {
    expect(cleanEntryNote('Rules may differ for some travelers.', italy, 'en')).toBe(
      `Rules may differ for some travelers. ${ENTRY_CAUTION}`,
    );
    expect(cleanEntryNote(undefined, italy, 'en')).toBe(ENTRY_CAUTION);
  });

  it('does not mix an English sentence into another language', () => {
    expect(cleanEntryNote('Le regole cambiano.', italy, 'it')).toBe('Le regole cambiano.');
    expect(cleanEntryNote('Il costo è di 7 €.', italy, 'it')).toBeUndefined();
    expect(cleanEntryNote(undefined, italy, 'it')).toBeUndefined();
  });
});
