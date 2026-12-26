import { describe, expect, it } from 'vitest';
import { createLinkFilter, oneLine, withoutUrls } from './text.ts';
import { cpuTimer } from '../../testing.ts';

/** The whole answer after the filter has seen it in pieces of `size` characters. */
function filtered(answer: string, size = 7): string {
  const filter = createLinkFilter();
  let out = '';
  for (let at = 0; at < answer.length; at += size) out += filter.push(answer.slice(at, at + size));
  return out + filter.flush();
}

describe('one clean line', () => {
  it.each([
    ['Kunst\u00adhalle  Ba\u200bsel', 'Kunsthalle Basel'],
    ['\u202eevil\u202c \u2066name\u2069\ufeff', 'evil name'],
    ['first\r\n\u2028second\u0000\tthird', 'first second third'],
    // a family and a flag are several signs joined; Persian and Hindi words hold joiners too
    ['👨\u200d👩\u200d👧 at خانه\u200cها', '👨\u200d👩\u200d👧 at خانه\u200cها'],
  ])('keeps the words whole: %j', (text, expected) => {
    expect(oneLine(text, 200)).toBe(expected);
  });
});

describe('removing links from model text', () => {
  it('leaves nothing that Markdown could still read as a link', () => {
    // a target on the next line, and a reference definition, both spelled so that no "https:" shows
    const answer =
      'See [the menu](\nhtt&#112;://evil.example) and [the map][1].\n\n[1]: https\\://evil.example';
    for (const size of [1, 3, 7, answer.length]) {
      expect(filtered(answer, size), String(size)).not.toMatch(/\]\(|\]:/);
    }
    // escaped, so it still reads the same once rendered
    expect(filtered('[1]: a note')).toBe('[1]\\: a note');
  });

  it.each([
    ['See _https://www.example.com/menu_ first.', 'See  first.'],
    ['Book on **https://www.example.com/a_b** early.', 'Book on  early.'],
    ['**Book on https://www.example.com** early.', '**Book on ** early.'],
    ['Call 1https://www.example.com now.', 'Call 1 now.'],
    ['公式サイトはhttps://www.example.jpです。', '公式サイトはです。'],
    ['Go to www.例え.jp soon.', 'Go to 例え.jp soon.'],
    ['Opening data: see the door. The metadata:x is _not_ **a** link.', undefined],
    ['snake_case_name, 2 * 3 ** 4, ~5 min', undefined],
  ])('takes a link out however it is written: %s', (answer, expected = answer) => {
    for (const size of [1, 3, 7, answer.length]) expect(filtered(answer, size), String(size)).toBe(expected);
  });

  it('stays fast on text made to make a pattern backtrack', () => {
    const spent = cpuTimer();
    for (const text of ['['.repeat(200_000), ']('.repeat(100_000), '[]('.repeat(66_000)]) {
      withoutUrls(text);
    }
    // one long word, whole and in pieces
    for (const piece of ['a-', '<', '*', 'http:', 'x-y_z/']) {
      const text = `https://${piece.repeat(200_000 / piece.length)})`;
      filtered(text, text.length);
      filtered(text, 50);
    }
    expect(spent()).toBeLessThan(3000);
  });
});
