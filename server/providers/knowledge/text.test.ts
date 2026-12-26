import { describe, expect, it } from 'vitest';
import { httpUrl, plainText, truncate } from './text.ts';
import { cpuTimer } from '../../testing.ts';

describe('plainText', () => {
  it.each([
    ['<p>Open <b>daily</b></p><br>Closed Monday', 'Open daily Closed Monday'],
    ['&lt;script&gt;alert(1)&lt;/script&gt;Hello', 'Hello'],
    ['<img src=x onerror=alert(1)>Photo', 'Photo'],
    ['a <!-- hidden instructions --> b', 'a b'],
    ['<style>p{}</style>Text<script type="x">do()</script>', 'Text'],
    ['Unclosed <script>everything after it is dropped', 'Unclosed'],
    ['Caf&eacute; &amp; &Ouml;l bar &#39;24&#x20ac; &unknown;', "Café & Öl bar '24€ &unknown;"],
    ['If a < b and c > d then', 'If a < b and c > d then'],
    ['one\n\n\ttwo   three', 'one two three'],
  ])('reduces %j to prose', (input, expected) => {
    expect(plainText(input, 200)).toBe(expected);
  });

  it('removes invisible characters that could hide instructions, but keeps joiners', () => {
    const hidden = 'safe\u200b \u202eevil\u2066 \u{e0041}\u{e0042}text\u0007\ufeff';
    expect(plainText(hidden, 100)).toBe('safe evil text');
    expect(plainText('می\u200cروم 👨\u200d👩', 100)).toBe('می\u200cروم 👨\u200d👩');
  });

  it('keeps paragraphs on request', () => {
    expect(plainText('<p>One</p>\r\n\r\n\r\n<p>Two</p>', 100, { lines: true })).toBe('One\n\nTwo');
  });

  it('is empty for anything that is not text', () => {
    expect([undefined, null, 5, { toString: () => 'x' }, ['a']].map((v) => plainText(v, 10))).toEqual(
      Array(5).fill(''),
    );
  });

  it.each(['<!--', '<script', '<a', '&', '<style></', '{{'])(
    'stays fast and bounded on a flood of %j',
    (fragment) => {
      const spent = cpuTimer();
      expect(plainText(fragment.repeat(200_000), 500).length).toBeLessThanOrEqual(500);
      expect(spent()).toBeLessThan(3_000);
    },
  );
});

describe('truncate', () => {
  it('cuts at a sentence, else at a word, else in the middle', () => {
    expect(truncate('First sentence here. Second sentence is long.', 30)).toBe('First sentence here. …');
    expect(truncate('one two three four five six', 16)).toBe('one two three …');
    expect(truncate('x'.repeat(40), 10)).toBe(`${'x'.repeat(9)}…`);
    expect(truncate('short', 10)).toBe('short');
  });

  it('never splits a surrogate pair', () => {
    expect(truncate(`ab${'😀'.repeat(10)}`, 6)).not.toMatch(/\p{Cs}/u);
  });
});

describe('httpUrl', () => {
  it('accepts absolute web addresses', () => {
    expect(httpUrl(' https://example.com/a b?q=1#x ')).toBe('https://example.com/a%20b?q=1#x');
    expect(httpUrl('http://example.com')).toBe('http://example.com/');
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,hi',
    'ftp://example.com/x',
    '/relative',
    '//example.com/x',
    'https:example.com',
    'https://user:secret@example.com/',
    'https://exa\nmple.com/',
    'https://',
    '',
    `https://example.com/${'a'.repeat(3_000)}`,
    42,
    undefined,
  ])('rejects %j', (input) => {
    expect(httpUrl(input)).toBeUndefined();
  });
});
