import { useEffect, useState } from 'react';

const loaded = new Map<() => Promise<unknown>, unknown>();

/**
 * A part of the accounts feature that is fetched only when wanted, so that a server without accounts
 * does not send it. A failed download is reported instead of breaking the screen it appears in, and
 * is tried again the next time or when the connection returns. `load` must be a module-level function.
 */
export function useChunk<T>(load: () => Promise<T>, wanted: boolean): { value: T | null; failed: boolean } {
  const [state, setState] = useState<{ value: T | null; failed: boolean }>(() => ({
    value: (loaded.get(load) as T | undefined) ?? null,
    failed: false,
  }));
  useEffect(() => {
    if (!wanted) return undefined;
    let current = true;
    const attempt = () => {
      load().then(
        (value) => {
          loaded.set(load, value);
          if (current) setState({ value, failed: false });
        },
        () => {
          if (current) setState({ value: null, failed: true });
        },
      );
    };
    attempt();
    window.addEventListener('online', attempt);
    return () => {
      current = false;
      window.removeEventListener('online', attempt);
    };
  }, [load, wanted]);
  return wanted ? state : { value: null, failed: false };
}
