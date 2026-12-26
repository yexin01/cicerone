/** `POST /api/chat`: the agent's answer as a stream. */
import { Hono } from 'hono';
import { ChatRequestSchema, type ChatStreamEvent } from '../../shared/api.ts';
import { runChat } from '../agent/chat/index.ts';
import { requireLlm } from '../lib/llm.ts';
import { sse } from '../lib/sse.ts';
import { jsonBody } from '../lib/validate.ts';
import type { AppDeps } from '../types.ts';

const ChatBodySchema = ChatRequestSchema.refine(
  ({ messages }) => messages.at(-1)?.role === 'user' && messages.at(-1)?.text.trim() !== '',
  { message: 'The last message must come from the user and say something.', path: ['messages'] },
);

export function chatRoutes(deps: AppDeps): Hono {
  const app = new Hono();

  app.post('/chat', jsonBody(ChatBodySchema), (c) => {
    requireLlm(deps);
    const body = c.req.valid('json');
    const res = sse<ChatStreamEvent>(
      c,
      async (send, signal) => {
        await runChat(deps, body, send, signal);
        await send({ type: 'done' });
      },
      { logger: deps.logger },
    );
    // the stream can carry grounded answers and place content, which no cache may keep
    res.headers.set('Cache-Control', 'no-store');
    return res;
  });

  return app;
}
