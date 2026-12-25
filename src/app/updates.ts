/**
 * The installed app: registers the service worker and notices when a newer build is waiting.
 *
 * Pages come from the worker's own copy, so reloading keeps showing the old build for as long as any tab
 * is open. The new one takes over when the traveler says so, and never under an open page by itself.
 */

/** A tab can stay open for days, while the browser only looks for a new build when a page is loaded. */
const CHECK_EVERY_MS = 60 * 60_000;

export function watchForUpdate(
  workers: ServiceWorkerContainer,
  onReady: (reload: () => void) => void,
): () => void {
  const stop = new AbortController();
  const { signal } = stop;

  const offer = (worker: ServiceWorker) => {
    // the first worker ever replaces nothing
    if (!workers.controller) return;
    onReady(() => {
      const reload = () => window.location.reload();
      // another tab was quicker and the new build is already in charge
      if (worker.state !== 'installed') return reload();
      workers.addEventListener('controllerchange', reload, { once: true });
      worker.postMessage({ type: 'SKIP_WAITING' });
    });
  };
  const follow = (worker: ServiceWorker | null) =>
    worker?.addEventListener('statechange', () => worker.state === 'installed' && offer(worker), { signal });

  const start = async () => {
    const registration = await workers.register('/sw.js');
    if (signal.aborted) return;
    if (registration.waiting) offer(registration.waiting);
    follow(registration.installing);
    registration.addEventListener('updatefound', () => follow(registration.installing), { signal });

    let checkedAt = Date.now();
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.visibilityState !== 'visible' || Date.now() - checkedAt < CHECK_EVERY_MS) return;
        checkedAt = Date.now();
        registration.update().catch(() => {}); // offline: there will be a next time
      },
      { signal },
    );
  };
  // Browsers can refuse a worker, in private windows for example. The app works without one.
  const begin = () => void start().catch(() => {});

  // after the page itself, whose files the worker would otherwise compete with
  if (document.readyState === 'complete') begin();
  else window.addEventListener('load', begin, { once: true, signal });
  return () => stop.abort();
}
