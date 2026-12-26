import { lookup } from 'node:dns';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPublicAddress } from './address.ts';
import { html, redirect, serve } from './__fixtures__/server.ts';
import { createSafeClient, type SafeFetchOptions } from './safeFetch.ts';
import { assertSafeUrl, normalizeUrl, publicHttpUrl } from './urlGuard.ts';

describe('isPublicAddress', () => {
  it.each([
    '0.0.0.0',
    '10.1.2.3',
    '100.64.0.1',
    '100.100.100.200', // Alibaba metadata
    '127.0.0.1',
    '127.255.255.254',
    '168.63.129.16', // Azure platform
    '169.254.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.0.0.192', // Oracle metadata
    '192.0.2.1',
    '192.88.99.1',
    '192.168.1.1',
    '198.18.0.1',
    '198.51.100.7',
    '203.0.113.9',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::127.0.0.1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:169.254.169.254',
    '::ffff:8.8.8.8',
    '64:ff9b::7f00:1',
    '64:ff9b:1::a9fe:a9fe',
    '100::1',
    '2001::1',
    '2001:db8::1',
    '2002:7f00:1::',
    '2002:a9fe:a9fe::1',
    '3fff::1',
    '5f00::1',
    'fc00::1',
    'fd00:ec2::254',
    'fe80::1',
    'fe80::1%eth0',
    'fec0::1',
    'ff02::1',
    'not-an-address',
    '1.2.3',
    '',
  ])('refuses %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    '1.1.1.1',
    '8.8.8.8',
    '93.184.216.34',
    '172.32.0.1',
    '2606:4700:4700::1111',
    '2001:4860:4860::8888',
  ])('allows %s', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });
});

describe('assertSafeUrl', () => {
  it.each([
    'file:///etc/passwd',
    'ftp://example.com/',
    'gopher://example.com/_x',
    'data:text/html,hi',
    'javascript:alert(1)',
    'ws://example.com/',
    'not a url',
    '//example.com/x',
    `https://example.com/${'a'.repeat(5000)}`,
  ])('rejects the scheme or shape of %s', (url) => {
    expect(() => assertSafeUrl(url)).toThrow(expect.objectContaining({ code: 'unsupported' }) as Error);
  });

  it.each([
    'http://user:pw@example.com/',
    'http://user@example.com/',
    'http://:pw@example.com/',
    'http://example.com:8080/',
    'http://example.com:22/',
    'https://example.com:25/',
    'http://localhost/',
    'http://LOCALHOST/',
    'http://ｌｏｃａｌｈｏｓｔ/',
    'http://127.0.0.1.:80/',
    'http://localhost./',
    'http://localhost../',
    'http://foo.localhost/',
    'http://printer.local/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://db.internal./',
    'http://router.lan/',
    'http://nas.home.arpa/',
    'http://svc.cluster.local/',
    'http://intranet/',
    'http://metadata/',
    'http://a.onion/',
    'http://127.0.0.1/',
    'http://127.0.0.1./',
    'http://127.1/',
    'http://0/',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://0x7f.0.0.1/',
    'http://017700000001/',
    'http://0177.0.0.1/',
    'http://%31%32%37.0.0.1/',
    'http://①②⑦.0.0.1/',
    'http://127。0。0。1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://2852039166/',
    'http://[::1]/',
    'http://[0:0:0:0:0:0:0:1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:a9fe:a9fe]/',
    'http://[::]/',
    'http://[fd00:ec2::254]/',
    'http://[fe80::1]/',
    'http://[64:ff9b::a9fe:a9fe]/',
    'http://[2002:a9fe:a9fe::]/',
    'http://example.com@127.0.0.1/',
  ])('blocks %s', (url) => {
    expect(() => assertSafeUrl(url)).toThrow(expect.objectContaining({ code: 'blocked_url' }) as Error);
  });

  it('accepts public pages on the two web ports and drops a trailing dot', () => {
    expect(assertSafeUrl('https://Example.COM./a?b=1').href).toBe('https://example.com/a?b=1');
    expect(assertSafeUrl('http://example.com:80/').port).toBe('');
    expect(assertSafeUrl('http://example.com:443/').port).toBe('443');
    expect(assertSafeUrl('https://93.184.216.34/').hostname).toBe('93.184.216.34');
    expect(assertSafeUrl('https://[2606:4700:4700::1111]/').hostname).toBe('[2606:4700:4700::1111]');
  });

  it('judges and requests one and the same parse of a confusing address', () => {
    // a backslash is a slash for http: the host is example.com and the rest is path
    const url = assertSafeUrl('http://example.com\\@127.0.0.1/admin');
    expect([url.hostname, url.pathname]).toEqual(['example.com', '/@127.0.0.1/admin']);
  });

  it('only passes on addresses a browser may safely load', () => {
    expect(publicHttpUrl('/a.jpg', 'https://example.com/post')).toBe('https://example.com/a.jpg');
    for (const bad of [
      'javascript:alert(1)',
      'data:image/png;base64,AAAA',
      'http://192.168.1.1/reboot',
      'http://localhost/x.png',
      `https://example.com/${'x'.repeat(2100)}`,
    ]) {
      expect(publicHttpUrl(bad, 'https://example.com/')).toBeUndefined();
    }
  });
});

describe('normalizeUrl', () => {
  const clean = (url: string) => normalizeUrl(new URL(url)).href;

  it('drops tracking parameters and fragments and keeps the rest byte for byte', () => {
    expect(clean('https://example.com/a?utm_source=x&q=a%20b+c&fbclid=1&id=7#frag')).toBe(
      'https://example.com/a?q=a%20b+c&id=7',
    );
    expect(clean('https://www.youtube.com/watch?v=abc&si=XYZ&feature=share')).toBe(
      'https://www.youtube.com/watch?v=abc',
    );
    expect(clean('https://www.instagram.com/p/x/?igsh=abc')).toBe('https://www.instagram.com/p/x/');
    expect(clean('https://maps.app.goo.gl/AbC?g_st=ic')).toBe('https://maps.app.goo.gl/AbC');
  });

  it('keeps parameters that only look like tracking on other sites', () => {
    expect(clean('https://shop.example.com/?s=pizza&t=1&si=2')).toBe(
      'https://shop.example.com/?s=pizza&t=1&si=2',
    );
  });
});

/* End to end against a local server ------------------------------------------------------------ */

let srv: Awaited<ReturnType<typeof serve>>;
let userAgentSeen = '';
let headersSeen: Record<string, unknown> = {};

beforeAll(async () => {
  const bomb = Buffer.alloc(20_000_000, 65);
  srv = await serve({
    '/ok': (req, res) => {
      userAgentSeen = req.headers['user-agent'] ?? '';
      headersSeen = req.headers;
      res
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'session=1' })
        .end('<p>ciao città</p>');
    },
    '/rel': redirect('ok', 301),
    '/to-private-ip': redirect('http://127.0.0.2/'),
    '/to-private-name': (_req, res) => {
      res.writeHead(302, { location: `http://private.example.com:${srv.port}/ok` }).end();
    },
    '/to-metadata': redirect('http://169.254.169.254/latest/meta-data/'),
    '/to-mapped': redirect('http://[::ffff:10.0.0.1]/'),
    '/to-file': redirect('file:///etc/passwd'),
    '/to-port': redirect('http://site.example.com:25/'),
    '/to-creds': redirect('http://a:b@site.example.com/'),
    '/to-localhost': redirect('http://localhost./'),
    '/to-junk': redirect('http://['),
    '/loop': redirect('/loop'),
    '/hop1': redirect('/hop2'),
    '/hop2': redirect('/hop3'),
    '/hop3': redirect('/hop4'),
    '/hop4': redirect('/hop5'),
    '/hop5': redirect('/ok'),
    '/hop0': redirect('/hop1'),
    '/gzip': html(''),
    '/gzip-ok': (_req, res) => {
      res
        .writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' })
        .end(gzipSync('<p>zipped</p>'));
    },
    '/br-ok': (_req, res) => {
      res
        .writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'br' })
        .end(brotliCompressSync('<p>brotli</p>'));
    },
    '/deflate-ok': (_req, res) => {
      res
        .writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'deflate' })
        .end(deflateSync('flat'));
    },
    '/gzip-bomb': (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' }).end(gzipSync(bomb));
    },
    '/br-bomb': (_req, res) => {
      res
        .writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'br' })
        .end(brotliCompressSync(bomb));
    },
    '/double': (_req, res) => {
      res
        .writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip, gzip' })
        .end(gzipSync(gzipSync(bomb)));
    },
    '/zstd': html('x', { 'content-encoding': 'zstd' }),
    '/bad-gzip': html('this is not gzip', { 'content-encoding': 'gzip' }),
    '/big': html('A'.repeat(200_000)),
    '/big-chunked': (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      for (let i = 0; i < 20; i++) res.write('B'.repeat(10_000));
      res.end();
    },
    '/declared-huge': (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'content-length': '999999999' });
      res.write('x');
    },
    '/binary': (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/octet-stream' }).end('x');
    },
    '/pdf': (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/pdf' }).end('%PDF-1.7');
    },
    '/no-type': (_req, res) => {
      res.writeHead(200).end('<p>x</p>');
    },
    '/json': (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end('{"a":1}');
    },
    '/lying': (_req, res) => {
      res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]));
    },
    '/latin1': (_req, res) => {
      res
        .writeHead(200, { 'content-type': 'text/html; charset=iso-8859-1' })
        .end(Buffer.from('città', 'latin1'));
    },
    '/meta-charset': (_req, res) => {
      res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(Buffer.from('<meta charset="windows-1252">città', 'latin1'));
    },
    '/bad-charset': html('plain', { 'content-type': 'text/html; charset=klingon' }),
    '/huge-header': (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'x-filler': 'y'.repeat(64 * 1024) }).end('x');
    },
    '/slow-headers': () => {},
    '/slow-body': (_req, res) => {
      // slow loris: a byte at a time, never finishing
      res.writeHead(200, { 'content-type': 'text/html' });
      const drip = setInterval(() => res.write('.'), 50);
      res.on('close', () => clearInterval(drip));
    },
    '/fail': (_req, res) => {
      res.writeHead(500, { 'content-type': 'text/html' }).end('boom');
    },
  });
});

afterAll(() => srv.close());

const client = (over: Partial<SafeFetchOptions> = {}) =>
  createSafeClient({
    userAgent: 'Cicerone/test (+https://example.com)',
    maxBytes: 100_000,
    ...srv.net,
    ...over,
  });

async function get(
  path: string,
  over: Partial<SafeFetchOptions> = {},
  accept: 'page' | 'json' = 'page',
  ms = 3000,
) {
  const c = client(over);
  const res = await c.get(new URL(path, srv.base), { accept, deadline: AbortSignal.timeout(ms) });
  if (res.kind !== 'body') throw new Error('unexpected redirect');
  return res;
}

const code = (
  path: string,
  over: Partial<SafeFetchOptions> = {},
  accept: 'page' | 'json' = 'page',
  ms = 10_000,
) =>
  get(path, over, accept, ms).then(
    () => 'ok',
    (err: { code?: string }) => err.code,
  );

describe('createSafeClient', () => {
  it('reads a page, identifies itself and sends no cookies or credentials', async () => {
    expect(await get('/ok')).toMatchObject({ text: '<p>ciao città</p>', contentType: 'text/html' });
    await get('/ok');
    expect(userAgentSeen).toBe('Cicerone/test (+https://example.com)');
    expect(headersSeen).not.toHaveProperty('cookie');
    expect(headersSeen).not.toHaveProperty('authorization');
    expect(headersSeen).not.toHaveProperty('referer');
  });

  it('decompresses and decodes what it accepts', async () => {
    expect((await get('/gzip-ok')).text).toBe('<p>zipped</p>');
    expect((await get('/br-ok')).text).toBe('<p>brotli</p>');
    expect((await get('/deflate-ok')).text).toBe('flat');
    expect((await get('/latin1')).text).toBe('città');
    expect((await get('/meta-charset')).text).toContain('città');
    expect((await get('/bad-charset')).text).toBe('plain');
    expect((await get('/json', {}, 'json')).text).toBe('{"a":1}');
  });

  it('follows redirects by hand, up to five', async () => {
    expect((await get('/rel')).url.pathname).toBe('/ok');
    expect(await code('/hop1')).toBe('ok');
    expect(await code('/hop0')).toBe('upstream');
    expect(await code('/loop')).toBe('upstream');
  });

  it.each([
    ['/to-private-ip', 'blocked_url'],
    ['/to-private-name', 'blocked_url'],
    ['/to-metadata', 'blocked_url'],
    ['/to-mapped', 'blocked_url'],
    ['/to-port', 'blocked_url'],
    ['/to-creds', 'blocked_url'],
    ['/to-localhost', 'blocked_url'],
    ['/to-file', 'unsupported'],
    ['/to-junk', 'upstream'],
  ])('re-validates the redirect target of %s', async (path, expected) => {
    expect(await code(path)).toBe(expected);
  });

  it('hands a redirect back when asked to stop there', async () => {
    const res = await client().get(new URL('/rel', srv.base), {
      accept: 'page',
      deadline: AbortSignal.timeout(2000),
      stopAt: () => true,
    });
    expect(res).toMatchObject({ kind: 'redirect' });
  });

  it('caps bytes before and after decompression', async () => {
    for (const path of ['/gzip-bomb', '/br-bomb', '/big', '/big-chunked', '/declared-huge']) {
      expect(await code(path), path).toBe('too_large');
    }
    // the default cap is 3 MB, well below a 20 MB bomb
    expect(await code('/gzip-bomb', { maxBytes: undefined })).toBe('too_large');
  });

  it('refuses stacked and unknown encodings and survives a broken one', async () => {
    expect(await code('/double')).toBe('unsupported');
    expect(await code('/zstd')).toBe('unsupported');
    expect(await code('/bad-gzip')).toBe('upstream');
  });

  it('accepts only the content types it was asked for, and only text', async () => {
    for (const path of ['/binary', '/pdf', '/no-type', '/json', '/lying']) {
      expect(await code(path), path).toBe('unsupported');
    }
    expect(await code('/ok', {}, 'json')).toBe('unsupported');
  });

  it('reports upstream failures', async () => {
    expect(await code('/fail')).toBe('upstream');
    expect(await code('/huge-header')).toBe('upstream');
    expect(await code('/ok', { resolve: (_h, done) => done(new Error('ENOTFOUND'), []) })).toBe('upstream');
    expect(await code('/ok', { resolve: (_h, done) => done(null, []) })).toBe('upstream');
  });

  it('tells a page that does not exist from one that cannot be had', async () => {
    expect(await code('/missing')).toBe('not_found');
  });

  it('times out on slow headers, a dripping body and a hanging resolver', async () => {
    for (const path of ['/slow-headers', '/slow-body']) {
      const started = Date.now();
      expect(await code(path, {}, 'page', 500), path).toBe('timeout');
      expect(Date.now() - started).toBeLessThan(2000);
    }
    expect(await code('/ok', { resolve: () => {} }, 'page', 300)).toBe('timeout');
  });

  it('stops when the caller goes away', async () => {
    const caller = new AbortController();
    const pending = client().get(new URL('/slow-headers', srv.base), {
      accept: 'page',
      signal: caller.signal,
      deadline: AbortSignal.timeout(5000),
    });
    setTimeout(() => caller.abort(), 50);
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
  });

  it('blocks a public-looking name that resolves inward, under the production policy', async () => {
    const strict = (addresses: string[]) =>
      createSafeClient({
        userAgent: 'x',
        resolve: (_h, done) =>
          done(
            null,
            addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
          ),
      }).get(new URL('http://totally-public.example.com/'), {
        accept: 'page',
        deadline: AbortSignal.timeout(2000),
      });

    for (const answer of [
      ['127.0.0.1'],
      ['169.254.169.254'],
      ['10.0.0.1'],
      ['::1'],
      ['::ffff:192.168.0.1'],
      ['fd00:ec2::254'],
      ['1.1.1.1', '127.0.0.1'], // one bad answer condemns the name
      ['2606:4700:4700::1111', '::1'],
    ]) {
      await expect(strict(answer), answer.join()).rejects.toMatchObject({ code: 'blocked_url' });
    }
  });

  it('works with what the system resolver returns, and still refuses it when it points inward', async () => {
    const system: SafeFetchOptions['resolve'] = (_host, done) =>
      lookup('localhost', { all: true, verbatim: true }, done);
    const local = client({ resolve: system, isAllowedAddress: (ip) => ip === '127.0.0.1' || ip === '::1' });
    await expect(
      local.get(new URL('/ok', srv.base), { accept: 'page', deadline: AbortSignal.timeout(2000) }),
    ).resolves.toMatchObject({ kind: 'body' });
    const strict = createSafeClient({ userAgent: 'x', resolve: system, allowedPorts: [String(srv.port)] });
    await expect(
      strict.get(new URL('/ok', srv.base), { accept: 'page', deadline: AbortSignal.timeout(2000) }),
    ).rejects.toMatchObject({ code: 'blocked_url' });
  });

  it('connects to the address it checked: a rebinding resolver gets no second chance', async () => {
    let calls = 0;
    const rebinding = client({
      resolve: (_h, done) => done(null, [{ address: ++calls === 1 ? '127.0.0.1' : '10.0.0.5', family: 4 }]),
    });
    const request = () =>
      rebinding.get(new URL('/ok', srv.base), { accept: 'page', deadline: AbortSignal.timeout(2000) });
    await expect(request()).resolves.toMatchObject({ kind: 'body' });
    expect(calls).toBe(1);
    await expect(request()).rejects.toMatchObject({ code: 'blocked_url' });
  });

  it('checks the connected peer again before sending anything', async () => {
    const before = srv.hits.length;
    let checks = 0;
    // passes the lookup check, fails on the connected socket
    expect(await code('/ok', { isAllowedAddress: () => ++checks === 1 })).toBe('blocked_url');
    expect(checks).toBe(2);
    expect(srv.hits.length).toBe(before);
  });

  it('refuses a private URL before any connection', async () => {
    const before = srv.hits.length;
    expect(await code(`http://127.0.0.2:${srv.port}/ok`)).toBe('blocked_url');
    await expect(
      createSafeClient({ userAgent: 'x' }).get(new URL(`http://127.0.0.1/ok`), {
        accept: 'page',
        deadline: AbortSignal.timeout(1000),
      }),
    ).rejects.toMatchObject({ code: 'blocked_url' });
    expect(srv.hits.length).toBe(before);
  });
});
