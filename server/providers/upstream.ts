/** What a failed call says about the service behind it, for whoever decides whether to ask again. */
import { AppError } from '../lib/errors.ts';

/** Nobody was asked: too many requests wait already, or the service is being left alone. */
export class NotAskedError extends AppError {}

/** The status a data service answered with, when that is why the request failed. */
export function upstreamStatus(err: unknown): number | undefined {
  if (!(err instanceof AppError)) return undefined;
  const details = err.details as { upstreamStatus?: unknown } | undefined;
  return typeof details?.upstreamStatus === 'number' ? details.upstreamStatus : undefined;
}

/** Whether a failure says the service is unusable right now, rather than refusing one request. */
export function isOutage(err: unknown): boolean {
  if (err instanceof NotAskedError) return false;
  if (err instanceof AppError && err.code === 'aborted') return false;
  const status = upstreamStatus(err);
  return status === undefined || status >= 500 || [401, 403, 408, 429].includes(status);
}
