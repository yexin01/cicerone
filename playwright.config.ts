// E2E_PORT picks the port (default 3100): give every worktree its own, e.g. E2E_PORT=3105.
// The run builds this worktree and starts its own demo-mode server; a taken port fails the run.
// E2E_REUSE=1 instead tests whatever already answers on that port (a server you started yourself).
import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT ?? 3100);
// Not "localhost": a program listening on ::1 only could then answer in this server's place.
const baseURL = `http://127.0.0.1:${port}`;
const reuse = process.env.E2E_REUSE === '1';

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
  use: { baseURL, serviceWorkers: 'block', trace: 'on-first-retry' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  // Tests the production build served by the standalone server, with the mock LLM.
  webServer: {
    command: 'npm run build && node server/node.ts',
    // Ready means this run's own server says so. Waiting on a URL would let any other server on
    // the port answer for it while the build is still running.
    ...(reuse ? { url: `${baseURL}/api/health` } : { wait: { stdout: /listening on http:/ } }),
    reuseExistingServer: reuse,
    timeout: 240_000,
    env: { PORT: String(port), CICERONE_MOCK: '1', RATE_LIMIT_PER_MINUTE: '600' },
  },
});
