import assert from 'node:assert/strict';

import {
  createFetchHttpClient,
  FeedRequestError,
  ResponseTooLargeError,
} from '../extension/feeds/httpClient';
import { serve } from '../../../../src/family/test/support/localServer';
import {
  redirectTo,
  scriptedTransport,
} from '../../../../src/family/test/support/scriptedTransport';

/**
 * NuGet's own feed client follows a redirect by hand, so a hop is judged before it is asked: it
 * used to let `fetch` follow and refuse a plain-http answer only after that request had been made,
 * so the names were already on the wire.
 */
describe('the NuGet feed client, given a redirect', () => {
  let transport: ReturnType<typeof scriptedTransport>;
  const answering = (...args: Parameters<typeof scriptedTransport>): void => {
    transport = scriptedTransport(...args);
  };
  const sent = (): string[] => transport.requests.map((request) => request.url);
  const redirect = (location: string) => redirectTo(location);
  const ok = () => () => ({ body: '{}', status: 200 });
  const http = () => createFetchHttpClient('test/1.0', undefined, transport);

  it('never asks a plain-http address elsewhere that an https feed points to', async () => {
    answering({
      'https://feed.example.test/v3/index.json': redirect('http://other.example.test/PLANTED'),
    });

    await assert.rejects(
      http().get('https://feed.example.test/v3/index.json', {
        maxBytes: 1000,
      }),
      (error: unknown) =>
        error instanceof FeedRequestError &&
        /feed\.example\.test/u.test(error.message) &&
        !error.message.includes('PLANTED'),
    );
    assert.deepEqual(sent(), ['https://feed.example.test/v3/index.json']);
  });

  it('follows one to https, and within a plain-http feed of the user’s own', async () => {
    answering({
      'http://feed.corp.test/a': redirect('/b'),
      'http://feed.corp.test/b': ok(),
      'https://feed.example.test/a': redirect('https://cdn.example.test/b'),
      'https://cdn.example.test/b': ok(),
    });
    const client = http();

    assert.equal((await client.get('https://feed.example.test/a', { maxBytes: 1000 })).status, 200);
    assert.equal((await client.get('http://feed.corp.test/a', { maxBytes: 1000 })).status, 200);
  });

  it('follows one to this machine when the feed is on this machine too', async () => {
    answering({
      'http://localhost:5000/v3/index.json': redirect('http://127.0.0.1:5001/b'),
      'http://127.0.0.1:5001/b': redirect('https://[::1]:5002/c'),
      'https://[::1]:5002/c': ok(),
    });

    assert.equal(
      (
        await http().get('http://localhost:5000/v3/index.json', {
          maxBytes: 1000,
        })
      ).status,
      200,
    );
    assert.equal(sent().length, 3);
  });

  it('never asks this machine when a feed elsewhere points there', async () => {
    for (const target of [
      'http://localhost:2375/containers/json',
      'http://127.0.0.1:8080/b',
      'http://[::1]:9000/b',
      'https://localhost:8443/b',
      'https://127.0.0.2/b',
      'https://[::ffff:127.0.0.1]/b',
      'https://rebind.example.test/b',
    ]) {
      answering(
        {
          'https://feed.example.test/a': redirect('https://cdn.example.test/hop'),
          'https://cdn.example.test/hop': redirect(target),
        },
        { 'rebind.example.test': 'thisMachine' },
      );

      await assert.rejects(
        http().get('https://feed.example.test/a', { maxBytes: 1000 }),
        (error: unknown) =>
          error instanceof FeedRequestError &&
          /feed\.example\.test/u.test(error.message) &&
          /this machine/u.test(error.message),
        target,
      );
      assert.deepEqual(
        sent(),
        ['https://feed.example.test/a', 'https://cdn.example.test/hop'],
        target,
      );
    }
  });

  it('gives up after five hops', async () => {
    answering(
      Object.fromEntries(
        Array.from({ length: 7 }, (_, hop) => [
          `https://feed.example.test/${String(hop)}`,
          redirect(`https://feed.example.test/${String(hop + 1)}`),
        ]),
      ),
    );

    await assert.rejects(
      http().get('https://feed.example.test/0', { maxBytes: 1000 }),
      FeedRequestError,
    );
    assert.equal(sent().length, 6);
  });

  it('never asks a private network when a feed elsewhere points there', async () => {
    answering({
      'https://feed.example.test/a': redirect('https://169.254.169.254/latest/meta-data/'),
    });

    await assert.rejects(
      http().get('https://feed.example.test/a', { maxBytes: 1000 }),
      (error: unknown) =>
        error instanceof FeedRequestError && /a private network/u.test(error.message),
    );
    assert.deepEqual(sent(), ['https://feed.example.test/a']);
  });

  it('never lets a feed on a private network hand its network to a host elsewhere', async () => {
    answering({
      'https://10.0.0.5/v3/index.json': redirect('https://cdn.example.test/b'),
      'https://cdn.example.test/b': redirect('https://10.0.0.6/PLANTED'),
    });

    await assert.rejects(
      http().get('https://10.0.0.5/v3/index.json', { maxBytes: 1000 }),
      (error: unknown) =>
        error instanceof FeedRequestError && /a private network/u.test(error.message),
    );
    assert.deepEqual(sent(), ['https://10.0.0.5/v3/index.json', 'https://cdn.example.test/b']);
  });
});

describe('the NuGet feed client, against a server on this machine', () => {
  it('reads an answer, refuses one over its bound, and gives up on one that never comes', async () => {
    const server = await serve((request, response) => {
      if (request.url === '/silent') {
        return;
      }

      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(request.url === '/large' ? 'x'.repeat(5000) : '{"version":"3.0.0"}');
    });

    try {
      const http = createFetchHttpClient('test/1.0', 200);
      const answer = await http.get(`${server.origin}/v3/index.json`, { maxBytes: 1000 });

      assert.equal(answer.status, 200);
      assert.equal(answer.contentType, 'application/json');
      assert.equal(new TextDecoder().decode(answer.body), '{"version":"3.0.0"}');
      await assert.rejects(
        http.get(`${server.origin}/large`, { maxBytes: 1000 }),
        ResponseTooLargeError,
      );
      await assert.rejects(
        http.get(`${server.origin}/silent`, { maxBytes: 1000 }),
        (error: unknown) => error instanceof FeedRequestError && /timed out/u.test(error.message),
      );
    } finally {
      await server.close();
    }
  });
});
