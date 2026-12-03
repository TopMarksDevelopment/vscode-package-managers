import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { json, serve } from '../../../../src/family/test/support/localServer';
import { assertFast } from '../../../../src/family/test/support/timing';
import {
  MAX_FILES,
  NotFoundError,
  parseProjectInfo,
  parseSimplePage,
  PyPi,
} from '../extension/pypi';
import { parseSimpleHtml } from '../extension/simpleHtml';
import { JSON_SAMPLE_PROJECT, SIMPLE_SAMPLE_PROJECT } from './support/syntheticPyPi';

/** What PyPI sent, saved as it arrived (see the README beside the files). */
const captured = (name: string): string =>
  readFileSync(path.join(__dirname, 'fixtures', 'pypi', name), 'utf8');

describe('a page of the Simple API, in its JSON form (synthetic)', () => {
  const listing = parseSimplePage(SIMPLE_SAMPLE_PROJECT, 'sample-project');

  it('lists each version once, newest first, from the names of its files', () => {
    assert.deepEqual(
      listing.versions.map((entry) => entry.version),
      ['3.0.0', '2.1.0rc1', '2.0.0.post1', '2.0.0', '1.3.0', '1.2.0', '1.0.0'],
    );
    assert.equal(listing.truncated, false);
  });

  it('says a version is yanked only when every file of it is, with the reason', () => {
    const yanked = listing.versions.filter((entry) => entry.yanked);

    assert.deepEqual(
      yanked.map((entry) => [entry.version, entry.yankedReason]),
      [['1.3.0', 'Broken metadata; use 2.0.0']],
    );
    assert.equal(
      listing.versions.find((entry) => entry.version === '2.0.0')?.yankedReason,
      undefined,
    );
  });

  it('says which versions have a wheel, what Python each needs and when it was first uploaded', () => {
    const of = (version: string): unknown =>
      listing.versions.find((entry) => entry.version === version);

    assert.deepEqual(of('1.2.0'), {
      published: '2022-01-10T12:30:00.123456Z',
      requiresPython: '>=3.8',
      version: '1.2.0',
      wheel: false,
      yanked: false,
    });
    assert.deepEqual(of('1.0.0'), {
      published: '2021-03-04T09:59:00.000000Z',
      requiresPython: '>=3.7',
      version: '1.0.0',
      wheel: true,
      yanked: false,
    });
    assert.deepEqual(of('3.0.0'), {
      published: '2024-05-05T05:05:05Z',
      requiresPython: '>=3.12',
      version: '3.0.0',
      wheel: true,
      yanked: false,
    });
  });
});

describe('a hostile page of the Simple API', () => {
  it('is refused when it is not a page at all', () => {
    for (const page of [null, 3, 'x', [], {}, { files: 'no' }, { files: {} }]) {
      assert.throws(() => parseSimplePage(page, 'a'), /not a Simple API page/u);
    }
  });

  it('passes over files of the wrong shape and values of the wrong type', () => {
    const listing = parseSimplePage(
      {
        files: [
          null,
          7,
          { filename: 7 },
          {
            filename: 'a-1.0-py3-none-any.whl',
            'requires-python': 9,
            'upload-time': 'yesterday',
            yanked: 1,
          },
          { filename: 'a-2.0-py3-none-any.whl', 'requires-python': 'not a specifier', yanked: '' },
          { filename: 'a-3.0-py3-none-any.whl', 'requires-python': `>=${'3.'.repeat(400)}0` },
          { __proto__: null, filename: 'a-4.0.tar.gz', yanked: 'x'.repeat(5000) },
        ],
      },
      'a',
    );

    assert.deepEqual(listing.versions, [
      { version: '4.0', wheel: false, yanked: true, yankedReason: 'x'.repeat(300) },
      { version: '3.0', wheel: true, yanked: false },
      { version: '2.0', wheel: true, yanked: true },
      { version: '1.0', wheel: true, yanked: false },
    ]);
  });

  it('reads no more files than any project has, and says the page was cut', () => {
    const files = Array.from({ length: 100_001 }, (_, index) => ({
      filename: `a-1.${String(index)}-py3-none-any.whl`,
    }));
    const listing = parseSimplePage({ files }, 'a');

    assert.equal(listing.truncated, true);
    assert.equal(listing.versions.length, 100_000);
  });

  it('reads a large page without waiting', () => {
    const files = Array.from({ length: 30_000 }, (_, index) => ({
      filename: `a-${String(index % 3000)}.0-cp3${String(index % 10)}-none-any.whl`,
      'requires-python': '>=3.8,<4,!=3.9.*',
      'upload-time': '2024-01-01T00:00:00Z',
      yanked: 'reason',
    }));

    assertFast('reading a large page', () => parseSimplePage({ files }, 'a'), 2000);
  });
});

describe("a project of PyPI's JSON API", () => {
  it('keeps the summary, the first line of the licence, and only links that are http or https', () => {
    assert.deepEqual(parseProjectInfo(JSON_SAMPLE_PROJECT), {
      license: 'MIT License',
      links: [
        { label: 'Documentation', url: 'https://docs.example.test/sample-project' },
        { label: 'Source', url: 'https://code.example.test/sample/sample-project' },
        { label: 'Homepage', url: 'https://sample.example.test/' },
        { label: 'PyPI', url: 'https://pypi.org/project/sample-project/' },
      ],
      summary: 'A sample project that exists only in a test fixture',
    });
  });

  it('prefers a licence expression, cuts long text and reads wrong types as absent', () => {
    assert.deepEqual(
      parseProjectInfo({
        info: {
          license: 'ignored',
          license_expression: 'MIT OR Apache-2.0',
          project_urls: ['not', 'a', 'table'],
          summary: 'x'.repeat(5000),
        },
      }),
      { license: 'MIT OR Apache-2.0', links: [], summary: 'x'.repeat(300) },
    );
    assert.deepEqual(
      parseProjectInfo({ info: { license: 7, summary: '   ', project_urls: { a: 3 } } }),
      {
        links: [],
      },
    );
    assert.throws(() => parseProjectInfo({ info: 'x' }), /not a project/u);
    assert.throws(() => parseProjectInfo(null), /not a project/u);
  });

  it('draws no link that names a user or holds a password, whatever it reads as', () => {
    assert.deepEqual(
      parseProjectInfo({
        info: {
          home_page: 'https://pypi.org@elsewhere.example.test/',
          project_urls: {
            Docs: 'https://user:hunter2@docs.example.test/',
            Fine: 'https://fine.example.test/a?b=c#d',
          },
        },
      }).links,
      [{ label: 'Fine', url: 'https://fine.example.test/a?b=c#d' }],
    );
  });

  it('keeps only so many links, each label cut, and none twice', () => {
    const urls = Object.fromEntries(
      Array.from({ length: 50 }, (_, index) => [
        `${'l'.repeat(100)}${String(index)}`,
        `https://example.test/${String(index % 30)}`,
      ]),
    );
    const { links } = parseProjectInfo({ info: { project_urls: urls } });

    assert.equal(links.length, 20);
    assert.ok(links.every((link) => link.label.length === 64));
  });
});

describe('asking PyPI, on this machine', () => {
  let server: LocalServer;
  let pypi: PyPi;
  const headers: Record<string, string | undefined>[] = [];
  const pages = new Map<string, { readonly body: unknown; readonly status: number }>();

  beforeEach(async () => {
    headers.length = 0;
    pages.clear();
    server = await serve((request, response) => {
      headers.push({ accept: request.headers.accept, agent: request.headers['user-agent'] });

      const page = pages.get(request.url ?? '');

      if (!page) {
        response.writeHead(404).end('Not found');
      } else if (typeof page.body === 'string') {
        response.writeHead(page.status, { 'content-type': 'text/html' }).end(page.body);
      } else {
        json(response, page.body, page.status);
      }
    });
    pypi = new PyPi(createFetchHttpClient('top-marks-python-package-manager/test'), {
      json: `${server.origin}/pypi`,
      simple: `${server.origin}/simple/`,
    });
  });

  afterEach(() => server.close());

  it('asks for the normalised name, in the JSON form, saying who is asking, and nothing more', async () => {
    pages.set('/simple/sample-project/', {
      body: SIMPLE_SAMPLE_PROJECT,
      status: 200,
    });

    const listing = await pypi.versions('Sample_Project');

    assert.equal(listing.versions[0]?.version, '3.0.0');
    assert.deepEqual(server.requests, [
      { authorization: undefined, url: '/simple/sample-project/' },
    ]);
    assert.deepEqual(headers, [
      {
        accept: 'application/vnd.pypi.simple.v1+json',
        agent: 'top-marks-python-package-manager/test',
      },
    ]);
  });

  it('asks once for two spellings of a name, and again after Refresh', async () => {
    pages.set('/simple/sample-project/', {
      body: SIMPLE_SAMPLE_PROJECT,
      status: 200,
    });

    await Promise.all([pypi.versions('sample.project'), pypi.versions('SAMPLE-PROJECT')]);
    assert.equal(server.requests.length, 1);

    pypi.expire();
    await pypi.versions('sample-project');
    assert.equal(server.requests.length, 2);
  });

  it('says a project is not there, as distinct from failing to ask, and asks again next time', async () => {
    await assert.rejects(pypi.versions('nobody-has-this'), NotFoundError);

    pages.set('/simple/broken/', { body: {}, status: 503 });
    await assert.rejects(pypi.versions('broken'), /127\.0\.0\.1:\d+ answered 503 for broken\./u);

    pages.set('/simple/broken/', { body: { files: [] }, status: 200 });
    assert.deepEqual((await pypi.versions('broken')).versions, []);
  });

  it('refuses an answer that is not JSON without repeating it', async () => {
    pages.set('/simple/page/', { body: '<html>secret-token-in-a-page</html>', status: 200 });

    await assert.rejects(pypi.versions('page'), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, 'The answer for page could not be read as JSON.');
      return true;
    });
  });

  it('never asks for text that is not a package name', async () => {
    for (const name of ['../etc', 'a/b', 'a?b=c', '', 'a b', '-r', 'a#b', '%2e%2e']) {
      await assert.rejects(pypi.versions(name), /not a valid package name/u);
      await assert.rejects(pypi.info(name), /not a valid package name/u);
    }

    assert.deepEqual(server.requests, []);
  });

  it('reads a project’s details from the JSON API, by its normalised name', async () => {
    pages.set('/pypi/sample-project/json', {
      body: JSON_SAMPLE_PROJECT,
      status: 200,
    });

    assert.equal((await pypi.info('Sample.Project')).license, 'MIT License');
    assert.equal(server.requests[0]?.url, '/pypi/sample-project/json');
    await assert.rejects(pypi.info('nobody-has-this'), NotFoundError);
  });

  it('stops waiting when the caller does, and leaves the answer for the next one', async () => {
    pages.set('/simple/slow/', { body: { files: [] }, status: 200 });

    const controller = new AbortController();
    const first = pypi.versions('slow', controller.signal);

    controller.abort();
    await assert.rejects(
      first,
      (error: unknown) => error instanceof Error && error.name === 'AbortError',
    );
    assert.deepEqual((await pypi.versions('slow')).versions, []);
  });
});

describe('what PyPI itself answers, as captured', () => {
  const page = (name: string): ReturnType<typeof parseSimplePage> =>
    parseSimplePage(JSON.parse(captured(`simple-${name}.json`)) as unknown, name);
  const fromHtml = (name: string): ReturnType<typeof parseSimplePage> => {
    const html = parseSimpleHtml(captured(`simple-${name}.html`), MAX_FILES);

    assert.equal(html.truncated, false);
    return parseSimplePage({ files: html.files }, name);
  };

  it('reads every version of requests from its 244 files, sdist-only ones included', () => {
    const listing = page('requests');

    assert.equal(listing.truncated, false);
    assert.equal(listing.versions.length, 160);
    assert.deepEqual(
      listing.versions.slice(0, 3).map((entry) => entry.version),
      ['2.34.2', '2.34.1', '2.34.0'],
    );
    assert.deepEqual(listing.versions.at(-1), {
      published: '2011-02-14T08:49:42.641660Z',
      version: '0.2.0',
      wheel: false,
      yanked: false,
    });
    assert.equal(listing.versions.filter((entry) => !entry.wheel).length, 77);
    assert.equal(
      listing.versions.find((entry) => entry.version === '2.31.0')?.requiresPython,
      '>=3.7',
    );
  });

  it('reads a yanked version with PyPI’s reason, and one yanked with none', () => {
    assert.deepEqual(
      page('requests')
        .versions.filter((entry) => entry.yanked)
        .map((entry) => [entry.version, entry.yankedReason]),
      [
        ['2.32.1', 'Yanked due to conflicts with CVE-2024-35195 mitigation '],
        ['2.32.0', 'Yanked due to conflicts with CVE-2024-35195 mitigation'],
      ],
    );
    // PyPI writes `"yanked": true` (and `data-yanked=""` in HTML) for a yank with no reason.
    assert.deepEqual(
      page('pip')
        .versions.filter((entry) => entry.yanked)
        .map((entry) => [entry.version, entry.yankedReason]),
      [
        ['21.2', 'See https://github.com/pypa/pip/issues/8711'],
        ['20.3.2', undefined],
        ['20.0', undefined],
      ],
    );
  });

  it('reads the same versions, wheels, yanks and Python bounds from the HTML form', () => {
    // The HTML form carries no upload time (PEP 700 is JSON only), so that is all that differs.
    const withoutTime = (listing: ReturnType<typeof parseSimplePage>): unknown[] =>
      listing.versions.map((entry) => ({ ...entry, published: undefined }));

    for (const name of ['requests', 'pip']) {
      assert.deepEqual(withoutTime(fromHtml(name)), withoutTime(page(name)), name);
      assert.ok(
        fromHtml(name).versions.every((entry) => entry.published === undefined),
        name,
      );
    }
  });

  it('reads the summary, licence and links of the project page and of one version’s', () => {
    const links = [
      { label: 'Documentation', url: 'https://requests.readthedocs.io' },
      { label: 'Source', url: 'https://github.com/psf/requests' },
      { label: 'PyPI', url: 'https://pypi.org/project/requests/' },
    ];

    assert.deepEqual(parseProjectInfo(JSON.parse(captured('json-requests.json'))), {
      license: 'Apache-2.0',
      links,
      summary: 'Python HTTP for Humans.',
    });
    assert.deepEqual(parseProjectInfo(JSON.parse(captured('json-requests-2.31.0.json'))), {
      license: 'Apache 2.0',
      links,
      summary: 'Python HTTP for Humans.',
    });
  });

  it('answers 404 with a body that is not a page, which the client never reads', () => {
    assert.equal(captured('404-simple-top-marks-no-such-project'), '404 Not Found');
  });
});
