// Vercel function. The Node.js runtime treats a default export with .fetch() as a web handler.
import app from '../server/app.ts';

// Same clock as the standalone server (see server/node.ts); the platform default is UTC already.
process.env.TZ = 'UTC';

export default app;
