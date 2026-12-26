// E2E_PORT picks the port (default 3100): give every worktree its own, e.g. E2E_PORT=3105.
// The run builds this worktree and starts its own demo-mode server; a taken port fails the run.
// E2E_REUSE=1 instead tests whatever already answers on that port (a server you started yourself).
// live.spec.ts gets a second server on E2E_PORT + 1000: the same build with a model key and open map
// data, both answered by a stand-in for the internet.
import { defineConfig, devices } from '@playwright/test';
import { faultsFile } from './e2e/live/faults.ts';

const port = Number(process.env.E2E_PORT ?? 3100);
const livePort = port + 1000;
// Not "localhost": a program listening on ::1 only could then answer in this server's place.
const address = (at: number) => `http://127.0.0.1:${at}`;
const reuse = process.env.E2E_REUSE === '1';
// Ready means this run's own server says so. Waiting on a URL would let any other server on the port
// answer for it while the build is still running.
const ready = { wait: { stdout: /listening on http:/ }, timeout: 240_000 };
const chrome = devices['Desktop Chrome'];

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  ...(process.env.CI ? { workers: 1 } : {}),
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  // Generous: several builds and browsers may share the machine.
  timeout: 60_000,
  expect: { timeout: 10_000 },
  // a service worker would answer in the server's place; pwa.spec.ts allows it for itself
  use: { serviceWorkers: 'block', trace: 'on-first-retry' },
  projects: [
    { name: 'chromium', testIgnore: 'live.spec.ts', use: { ...chrome, baseURL: address(port) } },
    { name: 'live', testMatch: 'live.spec.ts', use: { ...chrome, baseURL: address(livePort) } },
  ],
  // Both serve the production build; the second one starts when the first has made it.
  webServer: [
    {
      command: 'npm run build && node server/node.ts',
      ...(reuse ? { url: `${address(port)}/api/health`, reuseExistingServer: true } : ready),
      env: { PORT: String(port), CICERONE_MOCK: '1', RATE_LIMIT_PER_MINUTE: '600' },
    },
    {
      command: 'node --import ./e2e/live/internet.ts server/node.ts',
      ...ready,
      env: { PORT: String(livePort), GEMINI_API_KEY: 'stand-in', LIVE_FAULTS: faultsFile },
    },
  ],
});
