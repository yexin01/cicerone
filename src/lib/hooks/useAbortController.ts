import { useCallback, useEffect, useMemo, useRef } from 'react';

export interface AbortHandle {
  /** Aborts the previous request and returns the signal for the next one. */
  next: () => AbortSignal;
  abort: () => void;
}

/** One cancellable request at a time, aborted when the component goes away. */
export function useAbortController(): AbortHandle {
  const controller = useRef<AbortController | null>(null);
  const abort = useCallback(() => {
    controller.current?.abort();
    controller.current = null;
  }, []);
  const next = useCallback(() => {
    abort();
    controller.current = new AbortController();
    return controller.current.signal;
  }, [abort]);
  useEffect(() => abort, [abort]);
  return useMemo(() => ({ next, abort }), [next, abort]);
}
