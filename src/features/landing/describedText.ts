/** What was typed into "Describe your trip" stays through a reload or a detour until it is a form. */

const KEY = 'cicerone.landing.v1';

export function readText(): string {
  try {
    return window.localStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
}

export function keepText(text: string): void {
  try {
    if (text) window.localStorage.setItem(KEY, text);
    else window.localStorage.removeItem(KEY);
  } catch {
    // storage is blocked: the text lives as long as the page
  }
}
