import assert from 'node:assert/strict';

import { createFetchHttpClient } from '../extension/http';
import { serve } from './support/localServer';
import type { LocalServer } from './support/localServer';
import { jsonAnswer, redirectTo as redirect, scriptedTransport } from './support/scriptedTransport';

describe('createFetchHttpClient', () => {
  let transport: ReturnType<typeof scriptedTransport>;
  const answering = (...args: Parameters<typeof scriptedTransport>): void => {
    transport = scriptedTransport(...args);
  };
  const client = (userAgent = 'example/1.0') => createFetchHttpClient(userAgent, {}, transport);
  const urls = (): string[] => transport.requests.map((request) => request.url);
  const headersOf = (index: number): Readonly<Record<string, string>> =>
    transport.requests[index]?.options.headers ?? {};

  beforeEach(() => {
    answering({ 'https://example.test/a': jsonAnswer({ ok: true }) });
  });

  it('identifies itself on every request with the user agent it was given', async () => {
    const response = await client('example/1.0 (+mailto:someone@example.test)')(
      'https://example.test/a',
    );

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.deepEqual(urls(), ['https://example.test/a']);
    assert.deepEqual(headersOf(0), {
      'user-agent': 'example/1.0 (+mailto:someone@example.test)',
    });
  });

  it('sends a plain GET with no body and no credential unless the caller adds them', async () => {
    await client()('https://example.test/a');

    assert.equal(transport.requests[0]?.options.method, 'GET');
    assert.equal(transport.requests[0]?.options.body, undefined);
    assert.equal(Object.keys(headersOf(0)).includes('authorization'), false);
  });

  it('adds the caller’s headers and body for a POST, keeping the user agent', async () => {
    await client()('https://example.test/a', {
      body: '{}',
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    });

    assert.equal(transport.requests[0]?.options.method, 'POST');
    assert.equal(transport.requests[0]?.options.body, '{}');
    assert.deepEqual(headersOf(0), {
      'content-type': 'application/json',
      'user-agent': 'example/1.0',
    });
  });

  it('says where a redirect points, as it is, when the caller asks to see it', async () => {
    answering({ 'https://example.test/a': redirect('https://other.test/b') });

    const response = await client()('https://example.test/a', { redirect: 'manual' });

    assert.equal(response.status, 302);
    assert.equal(response.location, 'https://other.test/b');
    assert.equal(response.place, 'elsewhere');
    assert.deepEqual(urls(), ['https://example.test/a']);
  });

  describe('a redirect the caller does not ask to see', () => {
    it('is followed by hand, to https, with no credential carried on', async () => {
      answering({
        'https://example.test/a': redirect('https://other.test/b'),
        'https://other.test/b': redirect('/c', 307),
        'https://other.test/c': jsonAnswer({ ok: true }),
      });

      const response = await client()('https://example.test/a', {
        headers: { accept: 'application/json', authorization: 'Bearer PLANTED-S3CR3T' },
      });

      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ok: true });
      assert.deepEqual(urls(), [
        'https://example.test/a',
        'https://other.test/b',
        'https://other.test/c',
      ]);

      for (const index of [1, 2]) {
        assert.equal(headersOf(index).authorization, undefined);
        assert.equal(headersOf(index).accept, 'application/json');
        assert.equal(headersOf(index)['user-agent'], 'example/1.0');
      }
    });

    it('is refused, before anything is asked there, when it leads to plain http elsewhere', async () => {
      answering({ 'https://example.test/a?key=PLANTED': redirect('http://other.test/b') });

      await assert.rejects(
        client()('https://example.test/a?key=PLANTED'),
        (error: unknown) =>
          error instanceof Error &&
          /example\.test/u.test(error.message) &&
          /not followed/u.test(error.message) &&
          !error.message.includes('PLANTED'),
      );
      assert.deepEqual(urls(), ['https://example.test/a?key=PLANTED']);
    });

    it('is followed to this machine when the first address was on it too', async () => {
      answering({
        'http://localhost:4873/a': redirect('http://127.0.0.1:8080/b'),
        'http://127.0.0.1:8080/b': redirect('https://[::1]:8443/c'),
        'https://[::1]:8443/c': jsonAnswer({ ok: true }),
      });

      assert.equal((await client()('http://localhost:4873/a')).status, 200);
      assert.equal(transport.requests.length, 3);
    });

    it('is refused, before anything is asked there, when it leads to this machine from elsewhere', async () => {
      for (const target of [
        'http://127.0.0.1:8080/b',
        'http://localhost:2375/containers/json',
        'http://[::1]:9000/b',
        'https://localhost:8443/b',
        // Other spellings of this machine, and a name that resolves to it.
        'https://127.0.0.2/b',
        'https://0.0.0.0/b',
        'https://[::ffff:127.0.0.1]/b',
        'https://2130706433/b',
        'https://rebind.example.test/b',
      ]) {
        answering(
          {
            'https://example.test/a': redirect('https://other.test/hop'),
            'https://other.test/hop': redirect(target),
          },
          { 'rebind.example.test': 'thisMachine' },
        );

        await assert.rejects(
          client()('https://example.test/a'),
          (error: unknown) =>
            error instanceof Error &&
            /other\.test/u.test(error.message) &&
            /this machine/u.test(error.message),
          target,
        );
        assert.deepEqual(urls(), ['https://example.test/a', 'https://other.test/hop'], target);
      }
    });

    it('is refused when it leads to a private network from elsewhere, and followed from one', async () => {
      for (const target of [
        'https://169.254.169.254/latest/meta-data/',
        'https://10.0.0.1/b',
        'https://[fd00::1]/b',
        'https://intranet.example.test/b',
      ]) {
        answering(
          { 'https://example.test/a': redirect(target) },
          { 'intranet.example.test': 'privateNetwork' },
        );

        await assert.rejects(
          client()('https://example.test/a'),
          /a private network, which it was not sent to/u,
          target,
        );
        assert.deepEqual(urls(), ['https://example.test/a'], target);
      }

      answering({
        'https://10.0.0.5/a': redirect('https://10.0.0.6/b'),
        'https://10.0.0.6/b': redirect('https://cdn.example.test/c'),
        'https://cdn.example.test/c': jsonAnswer({ ok: true }),
      });
      assert.equal((await client()('https://10.0.0.5/a')).status, 200);
    });

    it('never lets a chain that has left for elsewhere come back nearer', async () => {
      answering({
        'http://localhost:4873/a': redirect('https://cdn.example.test/b'),
        'https://cdn.example.test/b': redirect('http://127.0.0.1:9000/c'),
        'http://127.0.0.1:9000/c': jsonAnswer({ ok: true }),
      });

      await assert.rejects(client()('http://localhost:4873/a'), /this machine, which it was not/u);
      assert.deepEqual(urls(), ['http://localhost:4873/a', 'https://cdn.example.test/b']);

      answering(
        {
          'https://10.0.0.5/a': redirect('https://cdn.example.test/b'),
          'https://cdn.example.test/b': redirect('https://intranet.example.test/PLANTED'),
        },
        { 'intranet.example.test': 'privateNetwork' },
      );

      await assert.rejects(client()('https://10.0.0.5/a'), /a private network, which it was not/u);
      assert.deepEqual(urls(), ['https://10.0.0.5/a', 'https://cdn.example.test/b']);
    });

    it('says where the chain is bound to now, the farthest any of its answers was', async () => {
      answering({
        'http://localhost:4873/a': redirect('https://10.0.0.6/b'),
        'https://10.0.0.6/b': redirect('http://localhost:4873/c'),
      });
      await assert.rejects(client()('http://localhost:4873/a'), /this machine/u);

      answering({
        'https://10.0.0.5/a': redirect('https://cdn.example.test/b'),
        'https://cdn.example.test/b': jsonAnswer({ ok: true }),
      });
      assert.equal((await client()('https://10.0.0.5/a')).place, 'elsewhere');
    });

    it('takes where the chain started from a caller that follows it by hand', async () => {
      answering({ 'http://127.0.0.1:9000/c': jsonAnswer({ ok: true }) });

      await assert.rejects(
        client()('http://127.0.0.1:9000/c', { firstPlace: 'elsewhere', redirect: 'manual' }),
        /this machine/u,
      );
      assert.deepEqual(urls(), []);
    });

    it('is given up after five hops', async () => {
      answering(
        Object.fromEntries(
          Array.from({ length: 7 }, (_, hop) => [
            `https://example.test/${String(hop)}`,
            redirect(`https://example.test/${String(hop + 1)}`),
          ]),
        ),
      );

      await assert.rejects(client()('https://example.test/0'), /redirected too many times/u);
      assert.equal(transport.requests.length, 6);
    });

    it('is never followed for a POST, so its body is not sent on', async () => {
      answering({ 'https://example.test/a': redirect('https://other.test/b', 307) });

      const response = await client()('https://example.test/a', {
        body: '{"names":["PLANTED"]}',
        method: 'POST',
      });

      assert.equal(response.status, 307);
      assert.equal(transport.requests.length, 1);
    });
  });
});

describe('createFetchHttpClient against a server that does not stop', () => {
  const servers: LocalServer[] = [];
  const open = async (...args: Parameters<typeof serve>): Promise<LocalServer> => {
    const server = await serve(...args);
    servers.push(server);
    return server;
  };

  after(async () => {
    await Promise.all(servers.map((server) => server.close()));
  });

  it('gives up on a body that goes on without end, and says how large it may be', async () => {
    const endless = await open((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"padding":"');
      const timer = setInterval(() => response.write('x'.repeat(65_536)), 2);
      response.on('close', () => clearInterval(timer));
    });
    const http = createFetchHttpClient('test/1.0', { maxBytes: 1_000_000 });
    const response = await http(`${endless.origin}/packument`);

    await assert.rejects(response.json(), /larger than 1000000 bytes/u);
  });

  it('refuses at once a body that says how long it is when that is too long', async () => {
    const announced = await open((_request, response) => {
      response.writeHead(200, { 'content-length': '5000000', 'content-type': 'application/json' });
      response.write('{');
    });
    const response = await createFetchHttpClient('test/1.0', { maxBytes: 1_000_000 })(
      `${announced.origin}/x`,
    );

    await assert.rejects(response.json(), /larger than 1000000 bytes/u);
  });

  it('gives up on a server that never answers, without naming more than its host', async () => {
    const silent = await open(() => undefined);
    const http = createFetchHttpClient('test/1.0', { timeoutMs: 150 });

    await assert.rejects(
      http(`${silent.origin}/path/with/a/t0ken?key=s3cret`),
      (error: unknown) =>
        error instanceof Error &&
        /timed out/u.test(error.message) &&
        error.message.includes(silent.host) &&
        !/t0ken|s3cret/u.test(error.message),
    );
  });

  it('keeps one time limit for the whole chain of redirects, not one for each hop', async () => {
    const slow = await open((request, response) => {
      const hop = Number(request.url?.slice(1));
      setTimeout(() => {
        response.writeHead(302, { location: `/${String(hop + 1)}` });
        response.end();
      }, 80);
    });
    const http = createFetchHttpClient('test/1.0', { timeoutMs: 200 });
    const started = Date.now();

    await assert.rejects(http(`${slow.origin}/0`), /timed out/u);
    assert.ok(Date.now() - started < 400, `took ${String(Date.now() - started)} ms`);
    assert.ok(slow.requests.length <= 3, `asked ${String(slow.requests.length)} times`);
  });

  it('gives up on a body that arrives too slowly, as it does on a server that is silent', async () => {
    const dribble = await open((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"a":"');
      const timer = setInterval(() => response.write('x'), 20);
      response.on('close', () => clearInterval(timer));
    });
    const http = createFetchHttpClient('test/1.0', { timeoutMs: 200 });
    const response = await http(`${dribble.origin}/x`);

    await assert.rejects(response.json(), /timed out/u);
  });

  it('reads a body as text under the same limits, for an answer that is not one JSON document', async () => {
    const lines = await open((request, response) => {
      response.writeHead(200, {
        'cache-control': 'public,max-age=600',
        'content-type': 'text/plain',
        etag: '"abc"',
      });

      if (request.url === '/endless') {
        const timer = setInterval(() => response.write('x'.repeat(65_536)), 2);
        response.on('close', () => clearInterval(timer));
        return;
      }

      response.end('{"vers":"1.0.0"}\n{"vers":"1.0.1"}\n');
    });
    const http = createFetchHttpClient('test/1.0', { maxBytes: 1_000_000 });
    const response = await http(`${lines.origin}/se/rd/serde`);

    assert.equal(await response.text?.(), '{"vers":"1.0.0"}\n{"vers":"1.0.1"}\n');
    assert.equal(response.etag, '"abc"');
    assert.equal(response.cacheControl, 'public,max-age=600');
    await assert.rejects(
      (await http(`${lines.origin}/endless`)).text?.() ?? Promise.resolve(),
      /larger than 1000000 bytes/u,
    );
  });

  it('still reads an ordinary answer, and a status without a body', async () => {
    const ordinary = await open((request, response) => {
      if (request.url === '/missing') {
        response.writeHead(404);
        response.end();
        return;
      }

      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ versions: { '1.0.0': {} } }));
    });
    const http = createFetchHttpClient('test/1.0', { maxBytes: 1000, timeoutMs: 2000 });

    assert.deepEqual(await (await http(`${ordinary.origin}/ok`)).json(), {
      versions: { '1.0.0': {} },
    });
    assert.equal((await http(`${ordinary.origin}/missing`)).status, 404);
  });
});
