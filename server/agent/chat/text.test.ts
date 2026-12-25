import { describe, expect, it } from 'vitest';
import { createLinkFilter, withoutUrls } from './text.ts';

/** The whole answer after the filter has seen it in pieces of `size` characters. */
function filtered(answer: string, size = 7): string {
  const filter = createLinkFilter();
  let out = '';
  for (let at = 0; at < answer.length; at += size) out += filter.push(answer.slice(at, at + size));
  return out + filter.flush();
}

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

  it('stays fast on text made to make a pattern backtrack', () => {
    const started = performance.now();
    for (const text of ['['.repeat(200_000), ']('.repeat(100_000), '[]('.repeat(66_000)]) {
      withoutUrls(text);
    }
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
