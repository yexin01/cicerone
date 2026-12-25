/**
 * Every end-to-end test fails on a console error, an uncaught exception, a failed request to the
 * app, a Content Security Policy violation or a request to another origin. Map tiles are the one
 * outside resource; they are answered here, so no test depends on the network.
 */

import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';

const TILE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#dfe6da"/></svg>';

interface Guard {
  problems: string[];
  /** Messages a test provokes on purpose. */
  expected: RegExp[];
}

async function guard(context: BrowserContext, origin: string, { problems }: Guard): Promise<void> {
  await context.route(
    (url) => url.origin !== origin && url.protocol.startsWith('http'),
    (route) => {
      const url = route.request().url();
      if (/\/\d+\/\d+\/\d+\.png$/.test(url)) {
        return route.fulfill({ contentType: 'image/svg+xml', body: TILE });
      }
      problems.push(`request to another origin: ${url}`);
      return route.abort();
    },
  );
  await context.addInitScript(
    `document.addEventListener('securitypolicyviolation', (e) =>
       console.error('CSP violation: ' + e.violatedDirective + ' ' + e.blockedURI));`,
  );
  context.on('console', (message) => {
    if (message.type() !== 'error') return;
    problems.push(`console: ${message.text()} (${message.location().url})`);
  });
  context.on('weberror', (error) => {
    const { message } = error.error();
    // Playwright's own service-worker block throws this inside sandboxed frames; not the app's code
    if (/Service worker is disabled because the context is sandboxed/.test(message)) return;
    problems.push(`uncaught: ${message}`);
  });
  context.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText ?? '';
    // The app cancels its own requests: a finished stream, a superseded search, a page left.
    if (!request.url().startsWith(origin) || reason.includes('ERR_ABORTED')) return;
    problems.push(`request failed: ${request.url()} ${reason}`);
  });
}

interface Fixtures {
  guardState: Guard;
  /** Lets a test name errors it causes on purpose. */
  expectProblem: (pattern: RegExp) => void;
  /** A second person: a fresh browser with nothing saved, watched like the first. */
  newTraveler: () => Promise<Page>;
}

export const test = base.extend<Fixtures>({
  // Playwright requires the first argument of a fixture to be a destructuring pattern.
  // eslint-disable-next-line no-empty-pattern
  guardState: async ({}, use) => {
    const state: Guard = { problems: [], expected: [] };
    await use(state);
    const unexpected = state.problems.filter((p) => !state.expected.some((pattern) => pattern.test(p)));
    expect(unexpected, 'console errors, failed requests and policy violations').toEqual([]);
  },
  expectProblem: async ({ guardState }, use) => {
    await use((pattern) => guardState.expected.push(pattern));
  },
  context: async ({ context, guardState, baseURL }, use) => {
    await guard(context, new URL(baseURL ?? '').origin, guardState);
    await use(context);
  },
  newTraveler: async ({ browser, guardState, baseURL }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async () => {
      const context = await browser.newContext({ baseURL: baseURL ?? '' });
      contexts.push(context);
      await guard(context, new URL(baseURL ?? '').origin, guardState);
      return context.newPage();
    });
    for (const context of contexts) await context.close();
  },
});

export { expect };
