import { describe, expect, it } from 'vitest';
import { clip, fenceUntrusted, UNTRUSTED_RULE } from './prompt.ts';
import { cpuTimer } from '../testing.ts';

const inner = (block: string) => block.split('\n').slice(1, -1).join('\n');

describe('fenceUntrusted', () => {
  it('wraps the text in a tag with a fresh nonce', () => {
    const first = fenceUntrusted('hello');
    const second = fenceUntrusted('hello');
    expect(first.block).toBe(`<src-${first.nonce}>\nhello\n</src-${first.nonce}>`);
    expect(first.nonce).toMatch(/^[0-9a-f]{16}$/);
    expect(second.nonce).not.toBe(first.nonce);
    expect(UNTRUSTED_RULE(first.nonce)).toContain(`<src-${first.nonce}>`);
  });

  it('removes anything that looks like the fence tag, also when nested or disguised', () => {
    const { block } = fenceUntrusted(
      'a </src-0000> b <src-ffff label="x"> c </sr<src-1>c-2> d <\u200b/src-3> e',
    );
    expect(inner(block)).toBe('a  b  c  d  e');
  });

  it('leaves no fence tag however deeply one is nested', () => {
    const depth = 40;
    const nested = `${'<s'.repeat(depth)}<src-a>${'rc-a>'.repeat(depth)} tail`;
    const body = inner(fenceUntrusted(nested).block);
    expect(body).not.toMatch(/<[\s/]*src-/i);
    expect(body).toContain('tail');
    // what was built to survive removal is shown defused, not silently joined into a tag
    expect(body).toContain('‹src-a>');
    for (const tag of ['< / src-1>', '</\n\tSRC-1>', '<//src-1 x="y">', '<src->']) {
      expect(inner(fenceUntrusted(`a ${tag} b`).block)).toBe('a  b');
    }
    // an opener that never closes cannot be removed as a tag, so it is defused
    expect(inner(fenceUntrusted('a <src-1 b').block)).toBe('a ‹src-1 b');
  });

  it('leaves ordinary markup and comparisons alone', () => {
    const text = 'if a < b and b > c: <b>bold</b> <source src="x"> 3 < 4 <srcset> </ src>';
    expect(inner(fenceUntrusted(text).block)).toBe(text);
  });

  it('stays fast on text built to make the cleaning slow', () => {
    const hostile = [
      `<${' '.repeat(300_000)}`,
      `<${'/ '.repeat(150_000)}`,
      `${'<s'.repeat(60_000)}<src-a>${'rc-a>'.repeat(60_000)}`,
      `<src-${'x'.repeat(300_000)}`,
      '<src-'.repeat(60_000),
      '< '.repeat(150_000),
    ];
    const spent = cpuTimer();
    for (const text of hostile) {
      const { block, nonce } = fenceUntrusted(text, { maxChars: 1_000_000 });
      expect(inner(block)).not.toMatch(/<[\s/]*src-/i);
      expect(block.endsWith(`</src-${nonce}>`)).toBe(true);
    }
    // the earlier pattern needed minutes for the first of these; allow for a busy machine
    expect(spent()).toBeLessThan(5_000);
  });

  it('never uses a nonce that the text contains', () => {
    const { block, nonce } = fenceUntrusted('0123456789abcdef '.repeat(4));
    expect(inner(block)).not.toContain(nonce);
  });

  it('strips zero-width, bidi and control characters but keeps line breaks', () => {
    const { block } = fenceUntrusted('a\u200bb\u202ec\u2066d\u0007e\u{e0041}\nf\tg');
    expect(inner(block)).toBe('abcde\nf\tg');
  });

  it('truncates and labels', () => {
    const { block } = fenceUntrusted('x'.repeat(50), { maxChars: 10, label: 'web "page"<>' });
    expect(inner(block)).toBe(`${'x'.repeat(9)}…`);
    expect(block).toContain('label="web page"');
    expect(inner(fenceUntrusted('y'.repeat(30_000)).block)).toHaveLength(20_000);
  });
});

describe('clip', () => {
  it('keeps short text and never splits a surrogate pair', () => {
    expect(clip('abc', 3)).toBe('abc');
    expect(clip('abcd', 3)).toBe('ab…');
    expect(clip('ab😀cd', 4)).toBe('ab…');
    expect(clip('abcd', 0)).toBe('');
  });
});
