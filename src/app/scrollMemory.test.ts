import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resizeElement } from '../components/ui/testing/environment.ts';

/** How far down the page can be scrolled, and where it is. */
const page = { longest: 0, y: 0 };
let stop = () => {};

/** The app as it starts in a page that was just loaded: nothing is left in memory. */
async function loadPage(longest: number): Promise<void> {
  stop();
  Object.assign(page, { longest, y: 0 });
  vi.resetModules();
  const { startScrollMemory } = await import('./scrollMemory.ts');
  stop = startScrollMemory();
}

function scrollTo(y: number): void {
  page.y = Math.min(y, page.longest);
  window.dispatchEvent(new Event('scroll'));
}

function grow(longest: number): void {
  page.longest = longest;
  resizeElement(document.body, 400, longest);
}

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, '', '/trip/rome/today');
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => page.y });
  vi.spyOn(window, 'scrollTo').mockImplementation((_x: number, y: number) => scrollTo(y));
});

afterEach(() => {
  stop();
  Reflect.deleteProperty(window, 'scrollY');
});

async function leaveAt(y: number): Promise<void> {
  await loadPage(2000);
  scrollTo(y);
  // a phone tells a page this before it drops it, and nothing later
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
}

it('comes back to the same place when the page is loaded again, once it is long enough', async () => {
  await leaveAt(1347);
  await loadPage(0);
  expect(page.y).toBe(0);
  grow(600);
  grow(1900);
  expect(page.y).toBe(1347);

  // and stays out of the way from then on
  scrollTo(200);
  grow(2100);
  expect(page.y).toBe(200);
});

it('leaves a traveler alone who scrolls before the page is there', async () => {
  await leaveAt(1347);
  await loadPage(600);
  window.dispatchEvent(new Event('touchstart'));
  scrollTo(100);
  grow(1900);
  expect(page.y).toBe(100);
});

it('starts at the top the next morning: Today has another day to show', async () => {
  await leaveAt(1347);
  const evening = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(evening + 10 * 3_600_000);
  await loadPage(1900);
  expect(page.y).toBe(0);
});

it('starts another page of the same tab at the top', async () => {
  await leaveAt(1347);
  window.history.pushState(null, '', '/trips');
  await loadPage(1900);
  grow(2000);
  expect(page.y).toBe(0);
});
