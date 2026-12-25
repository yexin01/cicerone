import { describe, expect, it } from 'vitest';
import { parseJsonReply } from './json.ts';

describe('parseJsonReply', () => {
  it.each<[string, string, unknown]>([
    ['plain JSON', '{"a":1}', { a: 1 }],
    ['surrounding whitespace', '\n  {"a":1}\n\n', { a: 1 }],
    ['a json fence', '```json\n{"a":1}\n```', { a: 1 }],
    ['an unlabelled fence', '```\n{"a":1}\n```', { a: 1 }],
    ['a fence inside prose', 'Here you go:\n```JSON\n{"a":1}\n```\nEnjoy!', { a: 1 }],
    ['a fence on one line', '```json{"a":1}```', { a: 1 }],
    ['leading and trailing prose', 'Sure! {"a":{"b":[1,2]}} Hope this helps.', { a: { b: [1, 2] } }],
    ['braces in the trailing prose', '{"a":1} (use {name} later)', { a: 1 }],
    ['braces before the object', 'Fill {this}: {"a":1}', { a: 1 }],
    ['braces and quotes inside strings', 'x {"a":"} \\" {","b":2} y', { a: '} " {', b: 2 }],
    ['code fences inside a string', '{"note":"```\\ncode\\n```"}', { note: '```\ncode\n```' }],
  ])('reads %s', (_name, reply, value) => {
    expect(parseJsonReply(reply)).toEqual({ ok: true, value });
  });

  it.each([
    ['nothing', ''],
    ['prose only', 'I cannot help with that.'],
    ['truncated output', '{"days":[{"stops":[{"title":"Colosseum"'],
    ['truncated output with a complete inner object', '{"days":[{"date":"2027-03-01"}'],
    ['a truncated fence', '```json\n{"a":1'],
    ['trailing commas', '{"a":1,}'],
  ])('gives up on %s', (_name, reply) => {
    expect(parseJsonReply(reply)).toEqual({ ok: false });
  });

  it('stays quick on a reply full of stray braces', () => {
    expect(parseJsonReply('{x} '.repeat(50_000))).toEqual({ ok: false });
    expect(parseJsonReply('{'.repeat(200_000))).toEqual({ ok: false });
  });
});
