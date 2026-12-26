import type { Logger } from '../types.ts';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

const SECRET_NAME = /(key|token|authorization|secret|password|apikey|cookie)$/;

/** Secrets that hide inside strings: query parameters, bearer tokens, userinfo and well-known key shapes. */
export function redactText(text: string): string {
  return text
    .replace(
      /([?&#](?:[\w.-]*(?:key|token|secret|signature|password)|auth|sig)=)[^&#\s"']+/gi,
      '$1[redacted]',
    )
    .replace(/\b(Bearer)\s+[\w.~+/=-]+/gi, '$1 [redacted]')
    .replace(/(\/\/)[^/@\s"':]+:[^/@\s"']*@/g, '$1[redacted]@')
    .replace(/\b(AIza|sb_secret_)[\w-]{8,}/g, '[redacted]');
}

function isSecretName(name: string): boolean {
  return SECRET_NAME.test(name.toLowerCase().replace(/[-_]/g, ''));
}

interface Sanitizing {
  /** Whether errors keep their stack traces. */
  stacks: boolean;
  ancestors: Set<object>;
}

function sanitize(value: unknown, options: Sanitizing): unknown {
  const { stacks, ancestors } = options;
  if (typeof value === 'string') return redactText(value);
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (typeof value !== 'object' || value === null) return value;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (value instanceof URL) return redactText(value.href);
  if (ancestors.has(value)) return '[circular]';

  ancestors.add(value);
  let result: unknown;
  if (Array.isArray(value)) {
    result = value.map((item) => sanitize(item, options));
  } else {
    const entries: [string, unknown][] =
      value instanceof Error
        ? [
            ['name', value.name],
            ['message', value.message],
            ['stack', stacks ? value.stack : undefined],
            ['cause', value.cause],
            ...Object.entries(value),
          ]
        : value instanceof Headers || value instanceof Map
          ? [...(value as Map<unknown, unknown>).entries()].map(([k, v]) => [String(k), v])
          : Object.entries(value);
    result = Object.fromEntries(
      entries.map(([name, item]) => [
        name,
        isSecretName(name) && item !== undefined ? '[redacted]' : sanitize(item, options),
      ]),
    );
  }
  ancestors.delete(value);
  return result;
}

function consoleSink(level: LogLevel): (line: string) => void {
  if (level === 'error') return (line) => console.error(line);
  if (level === 'warn') return (line) => console.warn(line);
  return (line) => console.log(line);
}

/** Structured logger: one JSON object per line, with secrets removed at any depth. */
export function createLogger(opts: { level: LogLevel; sink?: (line: string) => void }): Logger {
  const write = (level: Exclude<LogLevel, 'silent'>, msg: string, data?: Record<string, unknown>) => {
    if (RANK[level] < RANK[opts.level]) return;
    const entry: Record<string, unknown> = { time: new Date().toISOString(), level, msg: redactText(msg) };
    if (data) {
      // A warning is about trouble that was foreseen, such as a service that is down: where in the
      // code it was met helps nobody, and an outage would write it hundreds of times.
      const safe = sanitize(data, { stacks: level === 'error', ancestors: new Set() });
      for (const [name, value] of Object.entries(safe as Record<string, unknown>)) {
        if (!(name in entry)) entry[name] = value;
      }
    }
    (opts.sink ?? consoleSink(level))(JSON.stringify(entry));
  };
  return {
    debug: (msg, data) => write('debug', msg, data),
    info: (msg, data) => write('info', msg, data),
    warn: (msg, data) => write('warn', msg, data),
    error: (msg, data) => write('error', msg, data),
  };
}
