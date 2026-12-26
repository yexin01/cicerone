/**
 * Scroll restoration for window-scrolling pages: new pages start at the top; Back, Forward and loading
 * the page again return to where the traveler was. Positions are keyed by history entry and kept for
 * the tab, because a phone drops a page behind another app and loads it again on the way back.
 */
const KEY = 'ciceroneEntry';
const STORAGE_KEY = 'cicerone.scroll.v1';
/** Later than this a page has something else to say: Today starts with what comes next. */
const KEPT_MS = 60 * 60_000;
/** For a page that has to fetch what it shows. */
const GROWING_MS = 5_000;

const positions = load();
let poppedSinceArrival = false;
let stopReturning = () => {};

function load(): Map<string, number> {
  try {
    const { at = 0, places } = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '{}') as {
      at?: number;
      places?: [string, number][];
    };
    return new Map(Date.now() - at < KEPT_MS ? places : []);
  } catch {
    return new Map();
  }
}

function save(): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ at: Date.now(), places: [...positions] }));
  } catch {
    // without storage only the place on the page is lost
  }
}

function currentKey(): string | undefined {
  const state: unknown = window.history.state;
  if (typeof state !== 'object' || state === null) return undefined;
  const key = (state as Record<string, unknown>)[KEY];
  return typeof key === 'string' ? key : undefined;
}

function ensureKey(): void {
  if (currentKey()) return;
  const state: unknown = window.history.state;
  const base = typeof state === 'object' && state !== null ? state : {};
  window.history.replaceState({ ...base, [KEY]: Math.random().toString(36).slice(2) }, '');
}

/** Follows the page while it grows to its old length, unless the traveler moves in the meantime. */
function returnTo(target: number): void {
  const done = new AbortController();
  const { signal } = done;
  stopReturning = () => done.abort();
  const go = () => {
    if (signal.aborted) return;
    window.scrollTo(0, target);
    if (window.scrollY >= target - 1) done.abort();
  };
  const observer = new ResizeObserver(go);
  signal.addEventListener('abort', () => observer.disconnect());
  for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    window.addEventListener(type, stopReturning, { signal, passive: true });
  }
  window.setTimeout(stopReturning, GROWING_MS);
  observer.observe(document.body);
  go();
}

export function startScrollMemory(): () => void {
  window.history.scrollRestoration = 'manual';
  ensureKey();
  const remember = () => {
    const key = currentKey();
    if (key) positions.set(key, window.scrollY);
  };
  const popped = () => {
    poppedSinceArrival = true;
  };
  const hidden = () => {
    if (document.visibilityState === 'hidden') save();
  };
  const before = positions.get(currentKey() ?? '');
  if (before) returnTo(before);
  window.addEventListener('scroll', remember, { passive: true });
  window.addEventListener('popstate', popped);
  window.addEventListener('pagehide', save);
  document.addEventListener('visibilitychange', hidden);
  return () => {
    stopReturning();
    window.removeEventListener('scroll', remember);
    window.removeEventListener('popstate', popped);
    window.removeEventListener('pagehide', save);
    document.removeEventListener('visibilitychange', hidden);
  };
}

/** Call once the new page is in the DOM. */
export function arriveScroll(): void {
  const key = currentKey();
  const target = poppedSinceArrival && key ? (positions.get(key) ?? 0) : 0;
  poppedSinceArrival = false;
  stopReturning();
  ensureKey();
  if (target) returnTo(target);
  else window.scrollTo(0, 0);
}
