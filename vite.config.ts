import { getRequestListener } from '@hono/node-server';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import type { Hono } from 'hono';
import { defineConfig, isRunnableDevEnvironment, loadEnv, type Plugin } from 'vite';

/** Serves the Hono app on /api/* inside the Vite dev server (same port, HMR intact). */
function honoDev(entry: string): Plugin {
  return {
    name: 'cicerone:hono-dev',
    apply: 'serve',
    configureServer(server) {
      const ssr = server.environments.ssr;
      if (!isRunnableDevEnvironment(ssr)) throw new Error('ssr environment is not runnable');
      // Registered directly (no returned hook), so it runs before Vite's SPA fallback.
      server.middlewares.use((req, res, next) => {
        if (!/^\/api(?:[/?]|$)/.test(req.url ?? '')) return next();
        void (async () => {
          // runner.import() is cached and invalidated on file change
          const mod = await ssr.runner.import<{ default: Hono }>(entry);
          await getRequestListener(mod.default.fetch, { overrideGlobalObjects: false })(req, res);
        })().catch(next);
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  // Make .env* values visible to server code in dev; real environment variables win.
  // Only VITE_* names are ever exposed to the browser bundle.
  for (const [key, value] of Object.entries(loadEnv(mode, process.cwd(), ''))) {
    process.env[key] ??= value;
  }

  return {
    plugins: [react(), tailwindcss(), honoDev('/server/app.ts')],
    server: { port: 5173 },
  };
});
