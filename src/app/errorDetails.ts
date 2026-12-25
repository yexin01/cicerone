/** A new deployment (or a lost connection) leaves old pages unable to load their code. */
export function isChunkLoadError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /dynamically imported module|importing a module script failed|error loading dynamically/i.test(
      error.message,
    )
  );
}

/**
 * Text a traveller can paste into a bug report. The query string and hash are left out on purpose:
 * link-only share pages carry the whole trip there.
 */
export function errorDetails(error: unknown, now = new Date()): string {
  const description =
    error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error);
  return [
    description,
    `Page: ${window.location.pathname}`,
    `Time: ${now.toISOString()}`,
    `Browser: ${navigator.userAgent}`,
  ].join('\n');
}
