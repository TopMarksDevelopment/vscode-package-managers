import assert from 'node:assert/strict';
import type { LookupAddress } from 'node:dns';

import { vsCodeProxySupport } from '../extension/proxySupport';
import { AddressRefusedError, createTransport, readBody } from '../extension/transport';
import type { Resolve } from '../extension/transport';
import { serve } from './support/localServer';
import type { LocalServer } from './support/localServer';
import { patchWithProxyAgent, PROXY_SUPPORT_MODES } from './support/vsCodeProxyAgent';

/**
 * The transport as VS Code runs it: the extension host patches `http.request` and `https.request`,
 * and with `http.proxySupport` at `override`, its default, replaces the agent a request brings, and
 * that agent's `lookup` with it. These run the transport's guard under the real
 * `@vscode/proxy-agent`, applied as VS Code applies it, in each of the four modes, with no proxy
 * and with one.
 */
describe('the family transport under VS Code’s proxy support', () => {
  let server: LocalServer;
  let proxy: LocalServer;
  let port: string;

  before(async () => {
    server = await serve((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"ok":true}');
    });
    proxy = await serve((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"via":"proxy"}');
    });
    port = new URL(server.origin).port;
  });

  after(async () => {
    await server.close();
    await proxy.close();
  });

  beforeEach(() => {
    server.requests.length = 0;
    proxy.requests.length = 0;
  });

  const resolving =
    (table: Readonly<Record<string, string>>): Resolve =>
    (hostname, callback: (error: Error | null, addresses: LookupAddress[]) => void) => {
      const address = table[hostname];
      setImmediate(() =>
        address
          ? callback(null, [{ address, family: 4 }])
          : callback(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }), []),
      );
    };

  const text = async (sent: Awaited<ReturnType<ReturnType<typeof createTransport>>>) =>
    new TextDecoder().decode(await readBody(sent, 1000, () => new RangeError('large')));

  for (const mode of PROXY_SUPPORT_MODES) {
    describe(`at ${mode}, with no proxy`, () => {
      let undo: () => void;

      beforeEach(() => {
        undo = patchWithProxyAgent(mode);
      });

      afterEach(() => {
        undo();
      });

      it('refuses a name that resolves to this machine for a request that must not reach it', async () => {
        const send = createTransport(resolving({ 'rebind.example.test': '127.0.0.1' }), {
          proxySupport: () => mode,
        });

        await assert.rejects(
          send(`http://rebind.example.test:${port}/PLANTED`, { nearest: 'elsewhere' }),
          (error: unknown) => error instanceof AddressRefusedError && error.place === 'thisMachine',
        );
        assert.deepEqual(server.requests, []);
      });

      it('refuses an address written as this machine, which is never resolved', async () => {
        const send = createTransport(resolving({}), { proxySupport: () => mode });

        for (const host of ['127.0.0.1', '127.0.0.2', 'localhost', '[::ffff:127.0.0.1]']) {
          await assert.rejects(
            send(`http://${host}:${port}/PLANTED`, { nearest: 'elsewhere' }),
            AddressRefusedError,
            host,
          );
        }

        assert.deepEqual(server.requests, []);
      });

      it('still asks a name that may be anywhere, and an address on this machine', async () => {
        const send = createTransport(resolving({ 'dev.example.test': '127.0.0.1' }), {
          proxySupport: () => mode,
        });

        assert.equal(
          await text(await send(`http://dev.example.test:${port}/a`, {})),
          '{"ok":true}',
        );
        assert.equal(await text(await send(`${server.origin}/b`, {})), '{"ok":true}');
      });

      it('never lets a connection kept for a request that might go anywhere serve one that must not', async () => {
        const send = createTransport(resolving({ 'pooled.example.test': '127.0.0.1' }), {
          proxySupport: () => mode,
        });
        await text(await send(`http://pooled.example.test:${port}/a`, {}));

        await assert.rejects(
          send(`http://pooled.example.test:${port}/PLANTED`, { nearest: 'elsewhere' }),
          AddressRefusedError,
        );
        assert.deepEqual(
          server.requests.map((request) => request.url),
          ['/a'],
        );
      });
    });

    describe(`at ${mode}, behind a proxy`, () => {
      let undo: () => void;

      beforeEach(() => {
        undo = patchWithProxyAgent(mode, new URL(proxy.origin));
      });

      afterEach(() => {
        undo();
      });

      it('refuses an address written as this machine whatever the proxy would do with it', async () => {
        const send = createTransport(resolving({}), { proxySupport: () => mode });

        await assert.rejects(
          send(`http://127.0.0.2:${port}/PLANTED`, { nearest: 'elsewhere' }),
          AddressRefusedError,
        );
        assert.deepEqual(server.requests, []);
        assert.deepEqual(proxy.requests, []);
      });

      // Where the proxy is used, it is handed the name and resolves it itself: what the name
      // resolves to on this machine is not what is connected to, so it is not judged here. At `on`
      // the transport brings no agent of its own, so VS Code's proxy is used, as it was for `fetch`.
      const proxied = mode !== 'off';

      it(
        proxied
          ? 'hands a name to the proxy, which resolves it'
          : 'is not patched, so a name that resolves to this machine is refused',
        async () => {
          const send = createTransport(resolving({ 'rebind.example.test': '127.0.0.1' }), {
            proxySupport: () => mode,
          });
          const sending = send(`http://rebind.example.test:${port}/PLANTED`, {
            nearest: 'elsewhere',
          });

          if (proxied) {
            assert.equal(await text(await sending), '{"via":"proxy"}');
            assert.deepEqual(
              proxy.requests.map((request) => request.url),
              [`http://rebind.example.test:${port}/PLANTED`],
            );
          } else {
            await assert.rejects(sending, AddressRefusedError);
            assert.deepEqual(proxy.requests, []);
          }

          assert.deepEqual(server.requests, []);
        },
      );
    });
  }

  it('reads no setting outside VS Code, so the transport brings its own agents there', () => {
    assert.equal(vsCodeProxySupport(), undefined);
  });
});
