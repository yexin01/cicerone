import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { secureHeaders } from 'hono/secure-headers';

export function createApp() {
  const app = new Hono().basePath('/api');

  app.use('*', secureHeaders());
  // Vercel rejects request bodies > 4.5 MB before the function runs; stay below it.
  app.use(
    '*',
    bodyLimit({
      maxSize: 4 * 1024 * 1024,
      onError: (c) =>
        c.json({ error: { code: 'too_large', message: 'Payload too large', retryable: false } }, 413),
    }),
  );

  app.get('/health', (c) => c.json({ ok: true }));

  app.notFound((c) => c.json({ error: { code: 'not_found', message: 'Not found', retryable: false } }, 404));
  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    console.error(err);
    return c.json({ error: { code: 'internal', message: 'Internal error', retryable: false } }, 500);
  });

  return app;
}

const app = createApp();
export default app;
