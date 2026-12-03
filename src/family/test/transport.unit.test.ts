import assert from 'node:assert/strict';
import type { LookupAddress } from 'node:dns';
import { gzipSync } from 'node:zlib';

import { AddressRefusedError, createTransport, readBody } from '../extension/transport';
import type { Resolve } from '../extension/transport';
import { serve } from './support/localServer';
import type { LocalServer } from './support/localServer';

/**
 * The family's one way onto the network. What it adds to a plain request is that the address a name
 * resolves to is judged in the connection's own lookup, so what is checked is what is connected to:
 * a name cannot resolve to a public address for the check and to this machine for the connection
 * (other spellings of this machine).
 */
describe('the family transport', () => {
  let server: LocalServer;
  let port: string;

  before(async () => {
    server = await serve((request, response) => {
      if (request.url === '/empty-gzip') {
        response.writeHead(204, { 'content-encoding': 'gzip' });
        response.end();
        return;
      }

      if (request.url === '/unchanged-gzip') {
        response.writeHead(304, { 'content-encoding': 'gzip', etag: '"e"' });
        response.end();
        return;
      }

      if (request.url === '/gzip') {
        response.writeHead(200, { 'content-encoding': 'gzip' });
        response.end(gzipSync('{"compressed":true}'));
        return;
      }

      response.writeHead(200, { 'content-type': 'application/json', etag: '"e"' });
      response.end('{"ok":true}');
    });
    port = new URL(server.origin).port;
  });

  after(async () => {
    await server.close();
  });

  beforeEach(() => {
    server.requests.length = 0;
  });

  /** A resolver that answers from a table, as DNS would, and counts what it was asked. */
  const resolving = (
    table: Readonly<Record<string, readonly string[]>>,
  ): Resolve & { readonly asked: string[] } => {
    const asked: string[] = [];
    const resolve = (
      hostname: string,
      callback: (error: Error | null, a: LookupAddress[]) => void,
    ) => {
      asked.push(hostname);
      const addresses = table[hostname];
      setImmediate(() =>
        addresses
          ? callback(
              null,
              addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
            )
          : callback(
              Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }),
              [],
            ),
      );
    };
    return Object.assign(resolve, { asked });
  };

  it('refuses a name that resolves to this machine, before anything is sent, when it must not be near', async () => {
    const resolve = resolving({ 'rebind.example.test': ['127.0.0.1'] });
    const send = createTransport(resolve);

    await assert.rejects(
      send(`http://rebind.example.test:${port}/PLANTED`, { nearest: 'elsewhere' }),
      (error: unknown) => error instanceof AddressRefusedError && error.place === 'thisMachine',
    );
    await assert.rejects(
      send(`http://rebind.example.test:${port}/PLANTED`, { nearest: 'privateNetwork' }),
      AddressRefusedError,
    );
    assert.deepEqual(server.requests, []);
    assert.deepEqual(resolve.asked, ['rebind.example.test', 'rebind.example.test']);
  });

  it('refuses a name when any one of its addresses is too near, whichever would be tried first', async () => {
    const send = createTransport(
      resolving({ 'mixed.example.test': ['93.184.215.14', '127.0.0.1'] }),
    );

    await assert.rejects(
      send(`http://mixed.example.test:${port}/`, { nearest: 'elsewhere' }),
      AddressRefusedError,
    );
    assert.deepEqual(server.requests, []);
  });

  it('refuses every other spelling of this machine as written, which is never resolved', async () => {
    const resolve = resolving({});
    const send = createTransport(resolve);

    for (const host of ['127.0.0.2', '2130706433', '0x7f.1', '[::ffff:127.0.0.1]', 'localhost']) {
      await assert.rejects(
        send(`http://${host}:${port}/`, { nearest: 'elsewhere' }),
        (error: unknown) => error instanceof AddressRefusedError && error.place === 'thisMachine',
        host,
      );
    }

    await assert.rejects(
      send('http://169.254.169.254/latest/meta-data/', { nearest: 'elsewhere' }),
      (error: unknown) => error instanceof AddressRefusedError && error.place === 'privateNetwork',
    );
    assert.deepEqual(server.requests, []);
    assert.deepEqual(resolve.asked, []);
  });

  it('connects to a name that resolves to this machine when it may, and says where it was', async () => {
    const send = createTransport(resolving({ 'dev.example.test': ['127.0.0.1'] }));
    const sent = await send(`http://dev.example.test:${port}/a`, {
      headers: { 'user-agent': 'test/1.0' },
    });

    assert.equal(sent.status, 200);
    assert.equal(sent.header('etag'), '"e"');
    assert.equal(
      new TextDecoder().decode(await readBody(sent, 1000, () => new RangeError('large'))),
      '{"ok":true}',
    );
    // A name is never taken for this machine by where its connection went, which may be a proxy
    // on this machine; at most for a private network.
    assert.equal(sent.place, 'privateNetwork');
    assert.equal((await send(`${server.origin}/b`, {})).place, 'thisMachine');
  });

  it('never reuses a connection made for a request that might go anywhere for one that must not', async () => {
    const resolve = resolving({ 'pooled.example.test': ['127.0.0.1'] });
    const send = createTransport(resolve);
    const first = await send(`http://pooled.example.test:${port}/a`, {});
    await readBody(first, 1000, () => new RangeError('large'));

    await assert.rejects(
      send(`http://pooled.example.test:${port}/b`, { nearest: 'elsewhere' }),
      AddressRefusedError,
    );
    assert.deepEqual(
      server.requests.map((request) => request.url),
      ['/a'],
    );
  });

  it('never sends an address that holds a user name or password', async () => {
    const send = createTransport(resolving({}));

    await assert.rejects(
      send(`http://deploy:PLANTED-hunter2@127.0.0.1:${port}/`, {}),
      (error: unknown) => error instanceof TypeError && !error.message.includes('hunter2'),
    );
    assert.deepEqual(server.requests, []);
  });

  it('never asks a port that browsers never ask, as `fetch` refused', async () => {
    const resolve = resolving({ 'mail.example.test': ['127.0.0.1'] });
    const send = createTransport(resolve);

    for (const address of [
      'http://127.0.0.1:25/',
      'http://mail.example.test:25/',
      'https://registry.example.test:6667/',
      'http://localhost:110/',
      'http://127.0.0.1:10080/',
      'http://[::1]:22/',
    ]) {
      await assert.rejects(
        send(address, {}),
        /Port \d+ is one a request is never sent to/u,
        address,
      );
    }

    assert.deepEqual(resolve.asked, []);
    assert.equal((await send(`${server.origin}/`, {})).status, 200);
  });

  it('reads an answer with no body as empty, whatever encoding it names', async () => {
    const send = createTransport(resolving({}));
    const empty = await send(`${server.origin}/empty-gzip`, {});
    const unchanged = await send(`${server.origin}/unchanged-gzip`, {});

    assert.equal(empty.status, 204);
    assert.equal((await readBody(empty, 1000, () => new RangeError('x'))).byteLength, 0);
    assert.equal(unchanged.status, 304);
    assert.equal((await readBody(unchanged, 1000, () => new RangeError('x'))).byteLength, 0);
  });

  it('decodes a compressed body, and counts the bound on what it decodes to', async () => {
    const send = createTransport(resolving({}));

    assert.equal(
      new TextDecoder().decode(
        await readBody(await send(`${server.origin}/gzip`, {}), 1000, () => new RangeError('x')),
      ),
      '{"compressed":true}',
    );
    await assert.rejects(
      readBody(await send(`${server.origin}/gzip`, {}), 10, () => new RangeError('too large')),
      /too large/u,
    );
  });
});
