import { getRequestListener } from '@hono/node-server';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import type { Hono } from 'hono';
import { defineConfig, isRunnableDevEnvironment, loadEnv, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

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

/**
 * Installable app with an offline shell. Only our own static files are cached: nothing from /api or
 * another origin is kept, which provider terms require for Google content.
 */
function installable() {
  return VitePWA({
    // a new version waits until the traveler agrees to it (src/app/updates.ts, which also registers the
    // worker), so an open page never loses its lazy chunks
    registerType: 'prompt',
    injectRegister: false,
    manifest: {
      id: '/',
      name: 'Cicerone — AI travel planner',
      short_name: 'Cicerone',
      description: 'Trips checked against real places, opening hours and travel times.',
      start_url: '/',
      display: 'standalone',
      theme_color: '#f6f4ef',
      background_color: '#f6f4ef',
      icons: [
        { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
        { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
      // "Share to Cicerone": links and notes from other apps land in the import inbox
      share_target: {
        action: '/import',
        method: 'GET',
        params: { title: 'title', text: 'text', url: 'url' },
      },
    },
    workbox: {
      globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
      navigateFallback: '/index.html',
      navigateFallbackDenylist: [/^\/api(\/|$)/],
      cleanupOutdatedCaches: true,
    },
  });
}

export default defineConfig(({ mode }) => {
  // Make .env* values visible to server code in dev; real environment variables win.
  // Only VITE_* names are ever exposed to the browser bundle.
  for (const [key, value] of Object.entries(loadEnv(mode, process.cwd(), ''))) {
    process.env[key] ??= value;
  }

  return {
    plugins: [react(), tailwindcss(), installable(), honoDev('/server/app.ts')],
    server: { port: 5173 },
  };
});
