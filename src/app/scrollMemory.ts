/**
 * Scroll restoration for window-scrolling pages: new pages start at the top, Back and Forward return
 * to where the traveller was. Positions are keyed by history entry.
 */
const KEY = 'ciceroneEntry';
const positions = new Map<string, number>();
let poppedSinceArrival = false;
let sequence = 0;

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
  window.history.replaceState({ ...base, [KEY]: `${Date.now().toString(36)}-${++sequence}` }, '');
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
  window.addEventListener('scroll', remember, { passive: true });
  window.addEventListener('popstate', popped);
  return () => {
    window.removeEventListener('scroll', remember);
    window.removeEventListener('popstate', popped);
  };
}

/** Call once the new page is in the DOM. */
export function arriveScroll(): void {
  const key = currentKey();
  const target = poppedSinceArrival && key ? (positions.get(key) ?? 0) : 0;
  poppedSinceArrival = false;
  ensureKey();
  window.scrollTo(0, target);
}
