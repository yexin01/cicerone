/** Short, URL-safe, collision-resistant identifiers that work in browsers and on the server. */

let counter = 0;

function randomHex(): string {
  const api = globalThis.crypto;
  // randomUUID only exists in secure contexts; getRandomValues also works over plain http.
  if (typeof api?.randomUUID === 'function') {
    const hex = api.randomUUID().replace(/-/g, '');
    // The first and last groups of a v4 UUID carry no fixed version bits.
    return hex.slice(0, 8) + hex.slice(-8);
  }
  if (typeof api?.getRandomValues === 'function') {
    const bytes = api.getRandomValues(new Uint8Array(8));
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  counter += 1;
  const random = () =>
    Math.floor(Math.random() * 0x100000000)
      .toString(16)
      .padStart(8, '0');
  return `${random()}${random().slice(0, 4)}${(Date.now() + counter).toString(16).slice(-4)}`;
}

/** e.g. `newId('act')` -> `act-3f9c2a1b7d04e8c5`. */
export function newId(prefix?: string): string {
  const safePrefix = (prefix ?? '').replace(/[^A-Za-z0-9_-]+/g, '');
  return safePrefix ? `${safePrefix}-${randomHex()}` : randomHex();
}
