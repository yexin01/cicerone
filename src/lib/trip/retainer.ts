/**
 * Counts the mounted users of a per-trip background job. The job is stopped when the last one goes,
 * one microtask later: React StrictMode unmounts and mounts again synchronously.
 */
export function createRetainer(onIdle: (key: string) => void) {
  const counts = new Map<string, number>();
  return (key: string): (() => void) => {
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return () => {
      counts.set(key, (counts.get(key) ?? 1) - 1);
      queueMicrotask(() => {
        if (counts.get(key) === 0) {
          counts.delete(key);
          onIdle(key);
        }
      });
    };
  };
}
