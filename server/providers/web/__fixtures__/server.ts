/** A loopback web server for fetcher tests. */
import { createServer, type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SafeFetchOptions } from '../safeFetch.ts';

export type Routes = Record<string, (req: IncomingMessage, res: ServerResponse) => void>;

export async function serve(routes: Routes) {
  const hits: IncomingMessage[] = [];
  const handler: RequestListener = (req, res) => {
    hits.push(req);
    const route = routes[(req.url ?? '/').split('?')[0] ?? '/'];
    if (route) route(req, res);
    else res.writeHead(404, { 'content-type': 'text/html' }).end('<p>missing</p>');
  };
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  /** Test policy: only this loopback server is reachable; names starting with `private.` resolve inward. */
  const net: Partial<SafeFetchOptions> = {
    allowedPorts: ['', String(port)],
    isAllowedAddress: (ip) => ip === '127.0.0.1',
    resolve: (host, done) =>
      done(null, [{ address: host.startsWith('private.') ? '10.0.0.5' : '127.0.0.1', family: 4 }]),
  };
  return {
    port,
    hits,
    net,
    base: `http://site.example.com:${port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

export const html =
  (body: string, headers: Record<string, string> = {}) =>
  (_req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(body);
  };

export const redirect =
  (location: string, status = 302) =>
  (_req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(status, { location }).end();
  };
