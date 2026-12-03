import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type {
  HttpClient,
  HttpRequestOptions,
  HttpResponse,
} from '../../../../src/family/extension/http';
import {
  CentralSearch,
  centralSearchUrl,
  MAX_QUERY_CHARACTERS,
  MAX_RESULTS,
  MAX_SEARCH_CHARACTERS,
  readSearch,
} from '../extension/centralSearch';

const CAPTURES = path.join(__dirname, 'fixtures', 'maven', 'central-search');
const capture = (name: string): string => readFileSync(path.join(CAPTURES, name), 'utf8');

function answer(status: number, text: string, extra: Partial<HttpResponse> = {}): HttpResponse {
  return {
    json: () => Promise.reject(new Error('not JSON')),
    status,
    text: () => Promise.resolve(text),
    ...extra,
  };
}

function solr(docs: readonly unknown[], numFound = docs.length): string {
  return JSON.stringify({ response: { docs, numFound, start: 0 }, responseHeader: { status: 0 } });
}

interface Call {
  readonly options: HttpRequestOptions | undefined;
  readonly url: string;
}

function recording(respond: (url: string) => HttpResponse | Promise<HttpResponse>): {
  readonly calls: Call[];
  readonly http: HttpClient;
} {
  const calls: Call[] = [];

  return {
    calls,
    http: (url, options) => {
      calls.push({ options, url });
      return Promise.resolve(respond(url));
    },
  };
}

function required<T>(value: T | undefined): T {
  assert.notEqual(value, undefined);
  return value as T;
}

describe('centralSearchUrl', () => {
  it('is the Solr search on the fixed host, with the typed words and a fixed page size', () => {
    assert.equal(
      centralSearchUrl('guava'),
      `https://search.maven.org/solrsearch/select?q=guava&rows=${String(MAX_RESULTS)}&wt=json`,
    );
  });

  it('turns everything that is not a word, a dot, a dash, an underscore or a colon into a space', () => {
    // A leading wildcard made the service take longer than the 30 seconds when it was captured.
    assert.equal(new URL(required(centralSearchUrl('*guava'))).searchParams.get('q'), 'guava');
    assert.equal(new URL(required(centralSearchUrl('gu?va*'))).searchParams.get('q'), 'gu va');
    assert.equal(
      new URL(
        required(centralSearchUrl('a AND b OR (c) "d" +e -f ~g ^h {i} [j] \\k /l')),
      ).searchParams.get('q'),
      'a AND b OR c d e -f g h i j k l',
    );
  });

  it('cannot carry another parameter, a path or a host out of the text', () => {
    for (const text of [
      'x&rows=100000',
      'x#fragment',
      'x%26wt%3Dxml',
      'https://evil.example/x',
      'x\r\nHost: evil.example',
      'x\u0000y',
      'x‮y',
    ]) {
      const url = new URL(required(centralSearchUrl(text)));

      assert.equal(url.origin, 'https://search.maven.org');
      assert.equal(url.pathname, '/solrsearch/select');
      assert.deepEqual([...url.searchParams.keys()], ['q', 'rows', 'wt']);
      assert.equal(url.searchParams.get('rows'), String(MAX_RESULTS));
      assert.equal(url.hash, '');
      for (const bad of ['\r', '\n', '\u0000', '\u202E']) {
        assert.equal(url.href.includes(bad), false);
      }
    }
  });

  it('is nothing for text with no word in it, and nothing for text that is too long', () => {
    assert.equal(centralSearchUrl(''), undefined);
    assert.equal(centralSearchUrl('   '), undefined);
    assert.equal(centralSearchUrl('*?*'), undefined);
    assert.equal(centralSearchUrl('a'.repeat(MAX_QUERY_CHARACTERS + 1)), undefined);
    assert.notEqual(centralSearchUrl('a'.repeat(MAX_QUERY_CHARACTERS)), undefined);
  });
});

describe('readSearch, on what Central answered', () => {
  it('reads a common query as coordinates with the newest version the answer gives', () => {
    const read = readSearch(capture('common-guava.body'));

    assert.ok(read.ok);
    assert.equal(read.total, 386);
    assert.equal(read.hits.length, 5);
    assert.deepEqual(read.hits[0], {
      artifactId: 'guava',
      groupId: 'com.google.guava',
      id: 'com.google.guava:guava',
      latest: '33.4.8-jre',
    });
  });

  it('reads the second page the same way', () => {
    const read = readSearch(capture('paging-page2.body'));

    assert.ok(read.ok);
    assert.equal(read.total, 386);
    assert.ok(read.hits.length > 0);
  });

  it('reads no results as none, not as a failure', () => {
    assert.deepEqual(readSearch(capture('no-results.body')), {
      hits: [],
      ignored: 0,
      ok: true,
      total: 0,
    });
  });

  it('keeps at most MAX_RESULTS of an answer that gives more than were asked for', () => {
    const docs = Array.from({ length: 500 }, (_, index) => ({
      a: `artifact${String(index)}`,
      g: 'org.example',
      latestVersion: '1.0',
    }));
    const read = readSearch(solr(docs, 500));

    assert.ok(read.ok);
    assert.equal(read.hits.length, MAX_RESULTS);
    assert.equal(read.total, 500);
  });

  it('leaves out a result whose group or artifact is not plain, and counts it', () => {
    const read = readSearch(
      solr([
        { a: 'ok', g: 'org.example', latestVersion: '1.0' },
        { a: 'x', g: 'evil.example/../../etc' },
        { a: 'https://evil.example/x', g: 'org.example' },
        { a: 'x', g: 'org.example\r\nHost: evil.example' },
        { a: '${env.PLANTED_S3CR3T}', g: 'org.example' },
        { a: '..', g: 'org.example' },
        { a: 'x:y', g: 'org.example' },
        { a: 7, g: 'org.example' },
        { g: 'org.example' },
        null,
        'text',
        [],
      ]),
    );

    assert.ok(read.ok);
    assert.deepEqual(
      read.hits.map((hit) => hit.id),
      ['org.example:ok'],
    );
    assert.equal(read.ignored, 11);
  });

  it('shows no version rather than one that names a host, a path or a snapshot', () => {
    for (const latestVersion of [
      'https://evil.example/x',
      '1.0/../../x',
      '1.0-SNAPSHOT',
      '${env.PLANTED_S3CR3T}',
      '1.0\n2.0',
      7,
      null,
      '',
      'v'.repeat(500),
    ]) {
      const read = readSearch(solr([{ a: 'x', g: 'org.example', latestVersion }]));

      assert.ok(read.ok);
      assert.equal(read.hits.length, 1);
      assert.equal('latest' in required(read.hits[0]), false);
    }
  });

  it('builds the id from the group and artifact, never from the answer’s own id', () => {
    const read = readSearch(
      solr([
        { a: 'x', g: 'org.example', id: 'https://evil.example/pwned:1', latestVersion: '1.0' },
      ]),
    );

    assert.ok(read.ok);
    assert.equal(required(read.hits[0]).id, 'org.example:x');
    assert.doesNotMatch(JSON.stringify(read), /evil\.example/u);
  });

  it('shows a coordinate once, and never carries other fields of the answer into a result', () => {
    const read = readSearch(
      solr([
        { a: 'x', g: 'org.example', latestVersion: '1.0', text: ['https://evil.example'] },
        { a: 'x', g: 'org.example', latestVersion: '2.0' },
      ]),
    );

    assert.ok(read.ok);
    assert.equal(read.hits.length, 1);
    assert.deepEqual(Object.keys(required(read.hits[0])).sort(), [
      'artifactId',
      'groupId',
      'id',
      'latest',
    ]);
  });

  it('refuses text that is not JSON, or JSON of another shape', () => {
    for (const text of [
      '',
      '<html>502 Bad Gateway</html>',
      '{"response":',
      'null',
      '[]',
      '"text"',
      '7',
      '{}',
      '{"response":null}',
      '{"response":[]}',
      '{"response":{"docs":"x","numFound":1}}',
      '{"response":{"docs":{},"numFound":1}}',
      '{"response":{"numFound":1}}',
      '{"response":{"docs":[]}}',
      '{"response":{"docs":[],"numFound":"many"}}',
      '{"response":{"docs":[],"numFound":-1}}',
      '{"response":{"docs":[],"numFound":1.5}}',
      '{"response":{"docs":[],"numFound":1e400}}',
    ]) {
      assert.equal(readSearch(text).ok, false, text);
    }
  });

  it('refuses an answer that says it is an error', () => {
    assert.equal(
      readSearch(
        '{"error":{"msg":"too many clauses","code":400},"response":{"docs":[],"numFound":0}}',
      ).ok,
      false,
    );
    assert.equal(
      readSearch('{"responseHeader":{"status":400},"response":{"docs":[],"numFound":0}}').ok,
      false,
    );
  });

  it('does not run a result: a key that would change an object’s prototype changes nothing', () => {
    const read = readSearch(
      '{"response":{"docs":[{"__proto__":{"polluted":true},"a":"x","g":"org.example"}],"numFound":1}}',
    );

    assert.ok(read.ok);
    assert.equal(({} as { polluted?: boolean }).polluted, undefined);
    assert.equal(read.hits.length, 1);
  });

  it('survives a deeply nested answer by refusing it, not by crashing', () => {
    const deep = `${'['.repeat(100_000)}${']'.repeat(100_000)}`;

    assert.doesNotThrow(() => readSearch(`{"response":{"docs":[${deep}],"numFound":1}}`));
  });
});

describe('CentralSearch', () => {
  it('asks the one address and takes no redirect', async () => {
    const { calls, http } = recording(() => answer(200, capture('common-guava.body')));
    const found = await new CentralSearch(http).search('guava');

    assert.equal(found.kind, 'found');
    assert.equal(calls.length, 1);
    assert.equal(required(calls[0]).url, centralSearchUrl('guava'));
    assert.equal(required(calls[0]).options?.redirect, 'manual');
    assert.equal(required(calls[0]).options?.method, undefined);
    assert.equal(required(calls[0]).options?.body, undefined);
  });

  it('sends nothing that was not typed: no project name, no POM text, no credential', async () => {
    // A workspace full of planted values; only the argument of `search` can reach the request.
    const planted = ['PLANTED-S3CR3T-project', 'hunter2:artifact', 'com.example.PLANTED:internal'];
    const { calls, http } = recording(() => answer(200, solr([])));

    await new CentralSearch(http).search('guava');

    const sent = JSON.stringify(calls);

    for (const value of planted) {
      assert.doesNotMatch(sent, new RegExp(value, 'u'));
    }

    assert.deepEqual(Object.keys(required(calls[0]).options ?? {}).sort(), [
      'headers',
      'redirect',
      'signal',
    ]);
    assert.deepEqual(Object.keys(required(calls[0]).options?.headers ?? {}), ['accept']);
  });

  it('asks nothing for text that has no word in it, or is too long', async () => {
    const { calls, http } = recording(() => answer(200, solr([])));
    const search = new CentralSearch(http);

    assert.equal((await search.search('  ')).kind, 'found');
    assert.equal((await search.search('*')).kind, 'found');
    assert.equal((await search.search('a'.repeat(MAX_QUERY_CHARACTERS + 1))).kind, 'failed');
    assert.equal(calls.length, 0);
  });

  it('says a redirect is a failure and does not follow it', async () => {
    const { calls, http } = recording(() =>
      answer(302, '', { location: 'https://evil.example/solrsearch/select' }),
    );
    const found = await new CentralSearch(http).search('guava');

    assert.equal(found.kind, 'failed');
    assert.equal(calls.length, 1);
    assert.doesNotMatch(JSON.stringify(found), /evil\.example/u);
  });

  it('says what Central answered for a status that is not 200, and never reads the body', async () => {
    for (const status of [400, 403, 404, 429, 500, 503]) {
      const { http } = recording(() =>
        answer(status, '{"response":{"docs":[{"a":"x","g":"y"}],"numFound":1}}'),
      );
      const found = await new CentralSearch(http).search('guava');

      assert.deepEqual(found, {
        kind: 'failed',
        reason: `Maven Central’s search answered ${String(status)}.`,
      });
    }
  });

  it('refuses an answer larger than MAX_SEARCH_CHARACTERS without parsing it', async () => {
    const big = `{"response":{"docs":[],"numFound":0},"pad":"${'x'.repeat(MAX_SEARCH_CHARACTERS)}"}`;
    const found = await new CentralSearch(recording(() => answer(200, big)).http).search('guava');

    assert.equal(found.kind, 'failed');
    assert.match(found.kind === 'failed' ? found.reason : '', /larger than/u);
  });

  it('turns a body the client refused (too large, cut off) into a failure that names only the host', async () => {
    const { http } = recording(() =>
      answer(200, '', { text: () => Promise.reject(new RangeError('The response is too large.')) }),
    );
    const found = await new CentralSearch(http).search('guava');

    assert.equal(found.kind, 'failed');
    assert.match(found.kind === 'failed' ? found.reason : '', /search\.maven\.org/u);
  });

  it('says a slow answer timed out, and does not put the typed text in the sentence', async () => {
    const { http } = recording(() => {
      throw new Error('The request to search.maven.org timed out.');
    });
    const found = await new CentralSearch(http).search('PLANTED-S3CR3T-words');

    assert.equal(found.kind, 'failed');
    assert.match(found.kind === 'failed' ? found.reason : '', /in time/u);
    assert.doesNotMatch(JSON.stringify(found), /PLANTED/u);
  });

  it('stops when it is cancelled, and says nothing: the next search replaces it', async () => {
    const controller = new AbortController();
    const http: HttpClient = (_url, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
    const pending = new CentralSearch(http).search('guava', controller.signal);

    controller.abort();

    assert.deepEqual(await pending, { kind: 'aborted' });
  });

  it('does not ask at all for a search already cancelled', async () => {
    const { calls, http } = recording(() => answer(200, solr([])));
    const controller = new AbortController();

    controller.abort();

    assert.deepEqual(await new CentralSearch(http).search('guava', controller.signal), {
      kind: 'aborted',
    });
    assert.equal(calls.length, 0);
  });

  it('does not keep an answer: two searches are two requests', async () => {
    const { calls, http } = recording(() => answer(200, solr([])));
    const search = new CentralSearch(http);

    await search.search('guava');
    await search.search('guava');

    assert.equal(calls.length, 2);
  });

  it('reads a coordinate-shaped answer for an artifact that is not on Central as none', async () => {
    const found = await new CentralSearch(
      recording(() => answer(200, capture('no-results.body'))).http,
    ).search('org.example:nothing-here-at-all');

    assert.deepEqual(found, { hits: [], kind: 'found', total: 0 });
  });
});
