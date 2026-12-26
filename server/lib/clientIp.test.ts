import { describe, expect, it } from 'vitest';
import { parseTrustedHops, resolveClientIp } from './clientIp.ts';

describe('resolveClientIp', () => {
  it('ignores forwarding headers when no proxy is trusted', () => {
    expect(resolveClientIp({ forwardedFor: '1.2.3.4', socketAddress: '203.0.113.9', trustedHops: 0 })).toBe(
      '203.0.113.9',
    );
  });

  it('takes the entry the outermost trusted proxy observed', () => {
    const forwardedFor = 'spoofed, 198.51.100.7, 10.0.0.2';
    expect(resolveClientIp({ forwardedFor, socketAddress: '10.0.0.3', trustedHops: 1 })).toBe('10.0.0.2');
    expect(resolveClientIp({ forwardedFor, socketAddress: '10.0.0.3', trustedHops: 2 })).toBe('198.51.100.7');
  });

  it('falls back to the socket when the chain is shorter than the proxy count', () => {
    expect(
      resolveClientIp({ forwardedFor: '198.51.100.7', socketAddress: '203.0.113.9', trustedHops: 2 }),
    ).toBe('203.0.113.9');
    expect(resolveClientIp({ forwardedFor: ' , ', socketAddress: '203.0.113.9', trustedHops: 1 })).toBe(
      '203.0.113.9',
    );
    expect(resolveClientIp({ forwardedFor: null, trustedHops: 1 })).toBe('unknown');
  });

  it('knows a visitor again whose port the proxy wrote down as well', () => {
    const from = (forwardedFor: string) =>
      resolveClientIp({ forwardedFor, socketAddress: '10.0.0.3', trustedHops: 1 });
    expect(from('198.51.100.7:50001')).toBe('198.51.100.7');
    expect(from('[2001:db8::1]:50001')).toBe('2001:db8::1');
    expect(from('2001:db8::1')).toBe('2001:db8::1');
  });

  it('bounds the length of the key', () => {
    expect(resolveClientIp({ socketAddress: 'x'.repeat(200), trustedHops: 0 })).toHaveLength(64);
  });
});

describe('parseTrustedHops', () => {
  it('reads flags and counts', () => {
    expect(parseTrustedHops(undefined)).toBe(0);
    expect(parseTrustedHops('')).toBe(0);
    expect(parseTrustedHops('0')).toBe(0);
    expect(parseTrustedHops('false')).toBe(0);
    expect(parseTrustedHops('true')).toBe(1);
    expect(parseTrustedHops('1')).toBe(1);
    expect(parseTrustedHops('2')).toBe(2);
    expect(parseTrustedHops('99')).toBe(5);
    expect(parseTrustedHops('-1')).toBe(0);
    expect(parseTrustedHops('1.5')).toBe(0);
  });
});
