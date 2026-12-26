/** Small helpers shared by the live place and geocoding providers. */
import type { OpeningHours } from '../../../shared/schemas.ts';
import { abortedError, AppError } from '../../lib/errors.ts';

/**
 * Settles as soon as `signal` aborts, even when the work is shared with another caller through the
 * cache and keeps running for them.
 */
export function abortable<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortedError(signal.reason));
    const done = () => signal.removeEventListener('abort', onAbort);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        done();
        resolve(value);
      },
      (err: unknown) => {
        done();
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

export function isAbortError(err: unknown): boolean {
  return (err instanceof AppError && err.code === 'aborted') || (err as Error)?.name === 'AbortError';
}

/** A BCP 47 tag that is safe to forward to a provider, or nothing. */
export function languageTag(value: string | undefined): string | undefined {
  return value && /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(value) ? value : undefined;
}

export function primaryLanguage(value: string | undefined): string | undefined {
  return languageTag(value)?.split('-')[0]?.toLowerCase();
}

/** Open data is written by anyone: only plain web addresses may become links. */
export function webUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text || text.length > 2000 || /\s/.test(text)) return undefined;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
    const web = url.protocol === 'http:' || url.protocol === 'https:';
    return web && url.hostname.includes('.') && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

const WEEK = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export const ALWAYS_OPEN: OpeningHours = {
  periods: [{ open: { day: 0, hour: 0, minute: 0 } }],
  weekdayDescriptions: WEEK.map((day) => `${day}: Open 24 hours`),
};
