import { describe, expect, it } from 'vitest';
import { createLogger, type LogLevel } from './logger.ts';

function capture(level: LogLevel = 'debug') {
  const lines: string[] = [];
  return { lines, logger: createLogger({ level, sink: (line) => lines.push(line) }) };
}

describe('createLogger', () => {
  it('writes one JSON object per line', () => {
    const { lines, logger } = capture();
    logger.info('hello\nworld', { n: 1 });
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('\n');
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ level: 'info', msg: 'hello\nworld', n: 1 });
  });

  it('redacts secret-looking keys at any depth and secrets inside strings', () => {
    const { lines, logger } = capture();
    const data: Record<string, unknown> = {
      apiKey: 'S1',
      nested: [{ Authorization: 'S2', 'x-goog-api-key': 'S3', client_secret: 'S4', password: 'S5' }],
      headers: new Headers({ authorization: 'S6' }),
      url: 'https://x.example/?key=S7&q=ok',
      error: new Error('call failed: Bearer S8.abc'),
      inputTokens: 12,
    };
    data.self = data;
    logger.error('x', data);
    expect(lines[0]).not.toMatch(/S[1-8]/);
    expect(lines[0]).toContain('q=ok');
    expect(lines[0]).toContain('"inputTokens":12');
    expect(lines[0]).toContain('[circular]');
  });

  it('respects the level', () => {
    const quiet = capture('silent');
    quiet.logger.error('x');
    expect(quiet.lines).toEqual([]);
    const warn = capture('warn');
    warn.logger.info('x');
    warn.logger.warn('y');
    expect(warn.lines).toHaveLength(1);
  });
});
