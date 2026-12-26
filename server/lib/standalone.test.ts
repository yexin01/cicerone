import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { readFileSync } from 'node:fs';
import { Agent, request, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { describe, expect, it, onTestFinished } from 'vitest';
import { isGoogleMode, loadEnv } from '../env.ts';
import { readToEnd, standaloneDefaults } from './standalone.ts';

/** The file the README says to copy to .env.local, as Node reads it. */
const example = () =>
  parseEnv(readFileSync(new URL('../../.env.example', import.meta.url), 'utf8')) as Record<string, string>;

describe('standaloneDefaults', () => {
  it('listens on 3000 with the settings of an unedited .env.example', () => {
    expect(standaloneDefaults(example()).port).toBe(3000);
    expect(standaloneDefaults({}).port).toBe(3000);
    expect(standaloneDefaults({ PORT: '8080' }).port).toBe(8080);
    expect(standaloneDefaults({ PORT: '"8080"' }).port).toBe(8080);
  });

  it('finds nothing to complain about in an unedited .env.example', () => {
    expect(loadEnv(example()).problems).toEqual([]);
  });

  it.each([{}, { NODE_ENV: '' }])('never publishes one key as server and browser key (%o)', (set) => {
    const env = { ...set, GOOGLE_MAPS_API_KEY: 'same', GOOGLE_MAPS_BROWSER_KEY: 'same' };
    standaloneDefaults(env);
    expect(isGoogleMode(loadEnv(env))).toBe(false);
  });

  it('keeps a NODE_ENV that was chosen', () => {
    const env = { NODE_ENV: 'development' };
    standaloneDefaults(env);
    expect(loadEnv(env).nodeEnv).toBe('development');
  });
});

describe('readToEnd', () => {
  /** A server that refuses every post unread, and one connection to it. */
  async function connect() {
    const app = new Hono();
    app.use(bodyLimit({ maxSize: 4_000_000 }));
    app.post('/', async (c) => {
      await delay(20);
      return c.text('refused', 429);
    });
    app.get('/', (c) => {
      const words = async function* () {
        for (let i = 0; i < 8; i++) {
          yield new TextEncoder().encode(`${i} `);
          await delay(100);
        }
      };
      return c.body(ReadableStream.from(words()) as ReadableStream<Uint8Array>);
    });
    const outer = new Hono();
    outer.all('*', async (c) => {
      const answer = await app.fetch(c.req.raw, c.env);
      readToEnd(c.req.raw, answer);
      return answer;
    });
    const server = serve({ fetch: outer.fetch, port: 0 });
    await new Promise((resolve) => server.once('listening', resolve));
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    onTestFinished(() => {
      agent.destroy();
      server.close();
    });
    const { port } = server.address() as AddressInfo;
    return async (method: 'GET' | 'POST', body?: string) => {
      const call = request({ port, method, agent });
      const answered = new Promise<IncomingMessage>((resolve, reject) => {
        call.once('response', resolve).once('error', reject);
      });
      call.end(body);
      const answer = await answered;
      const connection = answer.socket.localPort;
      return { status: answer.statusCode, text: await text(answer), connection };
    };
  }

  it.each([1_000, 300_000, 3_000_000])(
    'keeps the connection of a refused request of %i bytes for the next one',
    async (size) => {
      const send = await connect();
      const refused = await send('POST', 'x'.repeat(size));
      expect(refused).toMatchObject({ status: 429, text: 'refused' });
      const { connection } = refused;
      expect(await send('GET')).toEqual({ status: 200, text: '0 1 2 3 4 5 6 7 ', connection });
    },
  );
});
