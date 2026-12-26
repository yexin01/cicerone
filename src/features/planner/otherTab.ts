/** Tells the other tabs of this browser that a plan is being written here. */

import { useEffect, useState } from 'react';
import { useGenerationStore } from '../../lib/stores/generation.ts';

/** Held while a plan is being written. The browser lets go of it by itself when the page goes away. */
const LOCK = 'cicerone-planning';

/** Not offered to a page that came over plain http. */
const lockManager = (): LockManager | undefined => navigator.locks;

/** To be called when a run has started. */
export function holdWhilePlanning(): void {
  const done = () =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (useGenerationStore.getState().generation?.status === 'running') return;
        stop();
        resolve();
      };
      const stop = useGenerationStore.subscribe(check);
      // the lock can come after a run that failed at once
      check();
    });
  // shared: each tab may have a plan of its own
  lockManager()
    ?.request(LOCK, { mode: 'shared' }, done)
    .catch(() => {});
}

async function isPlanningElsewhere(): Promise<boolean> {
  try {
    const { held = [] } = (await lockManager()?.query()) ?? {};
    return held.some(({ name }) => name === LOCK);
  } catch {
    return false;
  }
}

/**
 * What became of a plan that was sent off and has no outcome: another tab is still at it, or it was
 * cut off, by a reload for instance. `null` until that is known, and when there is no such plan.
 */
export function useUnfinishedPlan(sent: boolean) {
  const [asked] = useState(sent);
  const [found, setFound] = useState<'elsewhere' | 'cut off' | null>(null);
  useEffect(() => {
    if (!asked) return undefined;
    let current = true;
    void isPlanningElsewhere().then((elsewhere) => {
      if (current) setFound(elsewhere ? 'elsewhere' : 'cut off');
    });
    return () => {
      current = false;
    };
  }, [asked]);
  return { unfinished: found, forget: () => setFound(null) };
}
