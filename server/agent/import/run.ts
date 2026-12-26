/**
 * One import from start to finish: its overall time budget, cancellation, and the messages a
 * traveler gets when the model cannot help.
 */
import { anySignal } from '../../lib/abort.ts';
import { abortedError, AppError, throwIfAborted } from '../../lib/errors.ts';
import { LlmError, type AppDeps, type LlmProvider } from '../../types.ts';

export interface ImportLimits {
  /** Everything: fetching, model turns and place lookups. */
  totalMs: number;
  /** Watching a video before falling back to its title and description. */
  videoMs: number;
  /** Looking the places up, one a second. Whatever is unmatched by then stays in the list by name. */
  matchingMs: number;
}

const DEFAULT_LIMITS: ImportLimits = { totalMs: 90_000, videoMs: 45_000, matchingMs: 30_000 };

/** What is being read, to word failures. */
export type Material = 'page' | 'text' | 'picture' | 'booking';

export interface Run {
  deps: AppDeps;
  /** The traveler's request. Aborted means they are gone: stop quietly. */
  caller: AbortSignal;
  /** The traveler or the time budget: pass this to everything slow. */
  signal: AbortSignal;
  budget: AbortSignal;
  limits: ImportLimits;
}

const NO_MODEL =
  'Reading this needs the AI model, which is not set up on this server. Google Maps links and ' +
  'KML, GPX, GeoJSON or Google Takeout files can still be imported.';

export function requireModel(run: Run): LlmProvider {
  if (run.deps.llm) return run.deps.llm;
  throw new AppError('llm_not_configured', NO_MODEL);
}

const tooSlow = () =>
  new AppError('timeout', 'This import took too long. Try a shorter piece, or paste the text instead.');

/** Call before every fetch or model call: a cancelled import starts nothing new. */
export function checkRun(run: Run): void {
  throwIfAborted(run.caller);
  if (run.budget.aborted) throw tooSlow();
}

function upstreamMessage(retryable: boolean, material: Material): string {
  if (material === 'picture') {
    return 'The AI could not read this picture. Try another screenshot, or type the names in.';
  }
  if (retryable) return 'The AI service returned an error. Try the import again in a moment.';
  // includes a rejected key or billing setup, which trying again will not mend
  return material === 'booking'
    ? 'The AI service refused this. Enter the times and addresses by hand.'
    : 'The AI service refused this. Add the places by hand, or import a map link or file.';
}

function modelError(err: LlmError, material: Material): AppError {
  const cause = err;
  switch (err.code) {
    case 'not_configured':
      return new AppError('llm_not_configured', NO_MODEL, { cause });
    case 'rate_limited':
      return new AppError(
        'rate_limited',
        err.retryable
          ? 'The AI service is at its limit. Wait a minute, then import again.'
          : `The AI quota of this site is used up for now. Try again later, or ${
              material === 'booking' ? 'enter the times and addresses' : 'add the places'
            } by hand.`,
        { cause, retryable: err.retryable },
      );
    case 'overloaded':
      return new AppError(
        'provider_unavailable',
        'The AI model is overloaded. Try the import again in a few minutes.',
        { cause, retryable: true },
      );
    case 'invalid_output':
      return new AppError(
        'invalid_model_output',
        'The AI could not turn this into a list. Try again, or paste a shorter part.',
        { cause },
      );
    case 'safety_blocked':
      return new AppError(
        'bad_request',
        material === 'booking'
          ? 'The AI declined to read this. Enter the times and addresses by hand.'
          : 'The AI declined to read this. Paste just the names of the places instead.',
        { cause },
      );
    case 'grounding_unavailable':
    case 'unsupported':
      return new AppError(
        'provider_unavailable',
        'The AI model on this server cannot read this kind of input. Paste it as text instead.',
        { cause },
      );
    case 'timeout':
      return new AppError('timeout', 'The AI took too long. Try again with a shorter piece.', { cause });
    case 'upstream':
      return new AppError('upstream_error', upstreamMessage(err.retryable, material), {
        cause,
        retryable: err.retryable,
      });
    case 'aborted':
      return abortedError(cause);
  }
}

/**
 * Runs one import. A traveler who left gets `aborted` whatever else went wrong; our own deadline
 * reads as a timeout; model errors are worded for the person who pasted something.
 */
export async function withRun<T>(
  deps: AppDeps,
  caller: AbortSignal,
  material: Material,
  limits: Partial<ImportLimits>,
  work: (run: Run) => Promise<T>,
): Promise<T> {
  const all = { ...DEFAULT_LIMITS, ...limits };
  const budget = AbortSignal.timeout(all.totalMs);
  const run: Run = { deps, caller, budget, signal: anySignal([caller, budget]), limits: all };
  try {
    throwIfAborted(caller);
    const result = await work(run);
    throwIfAborted(caller);
    return result;
  } catch (err) {
    if (caller.aborted) throw abortedError(caller.reason);
    const cancelled = err instanceof LlmError && err.code === 'aborted';
    if (budget.aborted && (cancelled || (err instanceof AppError && err.code === 'aborted'))) throw tooSlow();
    throw err instanceof LlmError ? modelError(err, material) : err;
  }
}
