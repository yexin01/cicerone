/**
 * A signal that aborts with the first of `signals`, for the reason that one gives.
 *
 * In place of `AbortSignal.any`: Node keeps such a signal for good if it is aborted while a listener is
 * still on it, as the Gemini library leaves one after every answer, or if one of its parts is a time
 * limit. The stack of the reason then keeps all that the request held, its trip included.
 */
export function anySignal(signals: readonly (AbortSignal | undefined)[]): AbortSignal {
  const sources = signals.filter((signal) => signal !== undefined);
  const [only] = sources;
  if (only && sources.length === 1) return only;

  const controller = new AbortController();
  const follow = () => {
    const first = sources.find((signal) => signal.aborted);
    if (!first) return;
    for (const signal of sources) signal.removeEventListener('abort', follow);
    controller.abort(first.reason);
  };
  for (const signal of sources) signal.addEventListener('abort', follow);
  follow();
  return controller.signal;
}
