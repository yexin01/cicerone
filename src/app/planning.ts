import { useGenerationStore } from '../lib/stores/generation.ts';

const isRunning = (state: ReturnType<typeof useGenerationStore.getState>): boolean =>
  state.generation?.status === 'running' ||
  Object.values(state.refinements).some((run) => run.status === 'running');

/** Whether a trip is being planned or re-planned right now. Such a run ends with the page. */
export const isPlanningNow = (): boolean => isRunning(useGenerationStore.getState());
export const usePlanningNow = (): boolean => useGenerationStore(isRunning);

/**
 * Keeps the screen on until the returned function is called. A phone that locks itself after half a
 * minute cuts the connection a plan arrives on, and a plan takes longer than that.
 */
export function keepScreenOn(): () => void {
  if (!('wakeLock' in navigator)) return () => {};
  const stop = new AbortController();
  let lock: WakeLockSentinel | null = null;
  const acquire = async () => {
    if (document.visibilityState !== 'visible') return;
    try {
      const next = await navigator.wakeLock.request('screen');
      if (stop.signal.aborted) await next.release();
      else lock = next;
    } catch {
      // refused, by a battery saver for example: planning goes on without it
    }
  };
  void acquire();
  // the browser lets go whenever the page is hidden
  document.addEventListener('visibilitychange', () => void acquire(), { signal: stop.signal });
  return () => {
    stop.abort();
    lock?.release().catch(() => {});
  };
}
