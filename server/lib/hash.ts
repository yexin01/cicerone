/** Small non-cryptographic hash (FNV-1a) for stable ids and deterministic demo data. */
export function hashString(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function stableId(prefix: string, ...parts: unknown[]): string {
  return `${prefix}-${hashString(JSON.stringify(parts)).toString(36)}`;
}
