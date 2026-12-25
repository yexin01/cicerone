import { describe, expect, it } from 'vitest';
import { clip, fenceUntrusted, UNTRUSTED_RULE } from './prompt.ts';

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
