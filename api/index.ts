// Vercel function. The Node.js runtime treats a default export with .fetch() as a web handler.
import app from '../server/app.ts';

export default app;
