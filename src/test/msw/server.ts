/**
 * The mock API for tests:
 *
 * ```ts
 * const server = setupMswServer(); // at the top level of a test file
 * server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('demo'))));
 * ```
 */

import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { handlers } from './handlers.ts';

type Handler = (typeof handlers)[number];

/** Registers the listen / reset / close hooks. Unhandled requests are errors. */
export function setupMswServer(...extra: Handler[]) {
  const server = setupServer(...extra, ...handlers);
  beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
  afterEach(() => server.resetHandlers());
  afterAll(() => server.close());
  return server;
}

/**
 * The same function under its `use` name. Lint reads a `use*` call at the top level of a file as a
 * misplaced React hook, so prefer `setupMswServer`.
 */
export { setupMswServer as useMswServer };
export { handlers, url } from './handlers.ts';
export * from './fixtures.ts';
export * from './state.ts';
