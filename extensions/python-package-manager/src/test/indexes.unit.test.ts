import assert from 'node:assert/strict';
import { inspect } from 'node:util';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import type { HttpClient } from '../../../../src/family/extension/http';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { json, serve } from '../../../../src/family/test/support/localServer';
import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import { askRoute, IndexBook, IndexLookups } from '../extension/indexes';
import type { IndexListing } from '../extension/pypi';
import { NotFoundError } from '../extension/pypi';
import type { UserConfiguration, UserIndex } from '../extension/userConfig';
import { NO_USER_CONFIGURATION, readUserConfiguration } from '../extension/userConfig';

const SECRET = 'PLANTED-pw-S3CR3T-77aa-xyzzy';
const USER = 'deploy-PLANTED-user';
const LEAK = leakPattern(SECRET, USER, `${USER}:${SECRET}`);
const BASIC = `Basic ${Buffer.from(`${USER}:${SECRET}`).toString('base64')}`;
const FILE = { display: 'app/pyproject.toml', uri: '/ws/app/pyproject.toml' };
const http = createFetchHttpClient('top-marks-python-package-manager/test');

const userOf = (tool: 'pip' | 'uv', ...indexes: UserIndex[]): UserConfiguration => ({
  ...NO_USER_CONFIGURATION,
  [tool]: { indexes, noIndex: false },
});
const withUserInfo = (origin: string, path = '/simple'): string =>
  `${origin.replace('://', `://${USER}:${SECRET}@`)}${path}`;
const keyOf = (declared: { key: string } | { reason: string }): string =>
  'key' in declared ? declared.key : assert.fail(declared.reason);
const failure = async (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => assert.fail('expected a failure'),
    (error: unknown) => toErrorMessage(error),
  );

describe('asking an index', () => {
  let index: LocalServer;
  let other: LocalServer;

  beforeEach(async () => {
    other = await serve((_request, response) => json(response, { files: [] }));
    index = await serve((request, response) => {
      const url = request.url ?? '';

      if (url === '/simple/alpha/') {
        json(response, {
          files: [
            { filename: 'alpha-1.0.0-py3-none-any.whl' },
            { filename: 'alpha-1.1.0.tar.gz', yanked: 'withdrawn' },
          ],
        });
      } else if (url === '/html/alpha/') {
        response.writeHead(200, { 'content-type': 'text/html' });
        response.end(
          '<html><body><a href="../../f/alpha-2.0.0-py3-none-any.whl#sha256=0" data-requires-python="&gt;=3.9">x</a></body></html>',
        );
      } else if (url === '/private/alpha/') {
        if (request.headers.authorization === BASIC) {
          json(response, { files: [{ filename: 'alpha-3.0.0-py3-none-any.whl' }] });
        } else {
          response.writeHead(401).end(`who are you, at ${withUserInfo(index.origin)}?`);
        }
      } else if (url.startsWith('/moved/')) {
        response.writeHead(302, { location: `${other.origin}/simple/alpha/` }).end();
      } else if (url.startsWith('/broken/')) {
        response.writeHead(200).end(`<<< not a page, but ${withUserInfo(index.origin)} >>>{`);
      } else if (url.startsWith('/error/')) {
        response.writeHead(500).end(withUserInfo(index.origin));
      } else {
        response.writeHead(404).end();
      }
    });
  });

  afterEach(async () => {
    await index.close();
    await other.close();
  });

  const versions = (listing: IndexListing): string[] =>
    listing.versions.map((entry) => entry.version);

  it('reads the JSON form and the HTML form, and sends a package’s normalised name and nothing else', async () => {
    const book = new IndexBook({ trusted: true, user: NO_USER_CONFIGURATION });
    const jsonKey = keyOf(
      book.declare({ address: `${index.origin}/simple`, kind: 'Index', tool: 'uv' }, FILE),
    );
    const htmlKey = keyOf(
      book.declare({ address: `${index.origin}/html/`, kind: 'Index', tool: 'uv' }, FILE),
    );

    assert.deepEqual(versions(await book.page(jsonKey, 'Alpha', http)), ['1.1.0', '1.0.0']);
    assert.deepEqual(versions(await book.page(htmlKey, 'ALPHA', http)), ['2.0.0']);
    assert.deepEqual(
      index.requests.map((request) => [request.url, request.authorization]),
      [
        ['/simple/alpha/', undefined],
        ['/html/alpha/', undefined],
      ],
    );
    await assert.rejects(book.page(jsonKey, 'nosuch', http), NotFoundError);
    await assert.rejects(book.page(jsonKey, '../etc/passwd', http), /not a valid package name/u);
    await assert.rejects(book.page('i99', 'alpha', http), /no longer configured/u);
    assert.equal(index.requests.length, 3, 'a name that is not one is never sent');
  });

  it('sends the user’s own credential to the user’s own index, in a trusted workspace only', async () => {
    const user = userOf('uv', {
      address: withUserInfo(index.origin, '/private'),
      default: true,
      origin: 'environment',
    });
    const trusted = new IndexBook({ trusted: true, user });
    const untrusted = new IndexBook({ trusted: false, user });
    const key = keyOf(trusted.user('uv').default ?? { reason: 'none' });

    assert.deepEqual(versions(await trusted.page(key, 'alpha', http)), ['3.0.0']);
    assert.equal(index.requests.at(-1)?.authorization, BASIC);

    const refused = await failure(
      untrusted.page(keyOf(untrusted.user('uv').default ?? { reason: 'none' }), 'alpha', http),
    );

    assert.equal(index.requests.at(-1)?.authorization, undefined);
    assert.match(
      refused,
      /^127\.0\.0\.1:\d+ needs a credential, and this view has none it may send there\.$/u,
    );
    assert.deepEqual(
      [trusted, untrusted].map((book) => {
        const [, row] = book.sources([]);

        return [row?.credentialSet, row?.reason, row?.origin, row?.place];
      }),
      [
        [true, undefined, 'the environment', index.host],
        [
          false,
          'No credential is sent to it until the workspace is trusted.',
          'the environment',
          index.host,
        ],
      ],
    );
    assertNoLeak(LEAK, {
      printed: inspect([trusted, untrusted], { depth: 10, showHidden: true }),
      refused,
      serialised: JSON.stringify([trusted, untrusted]),
      sources: [trusted.sources([]), untrusted.sources([])],
    });
  });

  it('gives a name-keyed credential only to the index the user declared under that name', async () => {
    const user = await readUserConfiguration({
      env: {
        UV_INDEX: `corp=${index.origin}/private`,
        UV_INDEX_CORP_PASSWORD: SECRET,
        UV_INDEX_CORP_USERNAME: USER,
        // Nothing of the user's declares these names, so their credentials go nowhere.
        UV_INDEX_OTHER_PASSWORD: SECRET,
        UV_INDEX_OTHER_USERNAME: USER,
      },
      home: '/home/someone',
      platform: 'linux',
      readFile: () => Promise.resolve(undefined),
    });
    const book = new IndexBook({ trusted: true, user });
    // A workspace file that reuses the user's names for addresses of its own.
    const sameName = keyOf(
      book.declare(
        { address: `${other.origin}/simple`, kind: 'Index', name: 'corp', tool: 'uv' },
        FILE,
      ),
    );
    const otherName = keyOf(
      book.declare(
        { address: `${other.origin}/elsewhere`, kind: 'Index', name: 'other', tool: 'uv' },
        FILE,
      ),
    );
    // And one that names the user's own address, which is the user's index whoever repeats it.
    const sameAddress = keyOf(
      book.declare(
        { address: `${index.origin}/private/`, kind: 'Index', name: 'x', tool: 'uv' },
        FILE,
      ),
    );

    await book.page(sameName, 'alpha', http);
    await book.page(otherName, 'alpha', http).catch(() => undefined);
    assert.deepEqual(versions(await book.page(sameAddress, 'alpha', http)), ['3.0.0']);

    assert.ok(other.requests.length >= 2);
    assert.ok(other.requests.every((request) => request.authorization === undefined));
    assert.equal(index.requests.at(-1)?.authorization, BASIC);
    assert.equal(sameAddress, keyOf(book.userNamed('corp') ?? { reason: 'none' }));
  });

  it('drops a user name and password written in a workspace file’s address', async () => {
    const book = new IndexBook({ trusted: true, user: NO_USER_CONFIGURATION });
    const key = keyOf(
      book.declare(
        { address: withUserInfo(index.origin, '/private'), kind: 'Index', tool: 'poetry' },
        FILE,
      ),
    );
    const refused = await failure(book.page(key, 'alpha', http));

    assert.equal(index.requests.at(-1)?.authorization, undefined);
    assert.match(refused, /needs a credential/u);
    assert.equal(book.sources([])[1]?.credentialSet, false);
    assertNoLeak(LEAK, {
      printed: inspect(book, { depth: 10, showHidden: true }),
      refused,
      sources: book.sources([]),
    });
  });

  it('follows no redirect with a credential, and says so without saying where it pointed', async () => {
    const user = userOf('pip', {
      address: withUserInfo(index.origin, '/moved'),
      default: true,
      origin: 'file',
    });
    const book = new IndexBook({ trusted: true, user });
    const refused = await failure(
      book.page(keyOf(book.user('pip').default ?? { reason: 'none' }), 'alpha', http),
    );

    assert.equal(index.requests.at(-1)?.authorization, BASIC);
    assert.equal(other.requests.length, 0, 'the address the redirect names is never asked');
    assert.match(refused, /answered with a redirect, and a credential is never sent on/u);
    assert.doesNotMatch(refused, new RegExp(other.host.replace('.', String.raw`\.`), 'u'));

    // Without a credential there is nothing to protect, and the redirect is followed.
    const plain = new IndexBook({ trusted: true, user: NO_USER_CONFIGURATION });

    await plain.page(
      keyOf(plain.declare({ address: `${index.origin}/moved`, kind: 'Index', tool: 'uv' }, FILE)),
      'alpha',
      http,
    );
    assert.deepEqual(
      other.requests.map((request) => request.authorization),
      [undefined],
    );
  });

  it('never repeats an address, a credential or an index’s own words in a failure', async () => {
    const outputs: string[] = [];

    for (const path of ['/broken', '/error', '/private']) {
      const book = new IndexBook({
        trusted: true,
        user: userOf('uv', {
          address: withUserInfo(index.origin, path).replace(
            SECRET,
            path === '/private' ? 'wrong' : SECRET,
          ),
          default: true,
          origin: 'environment',
        }),
      });

      outputs.push(
        await failure(
          book.page(keyOf(book.user('uv').default ?? { reason: 'none' }), 'alpha', http),
        ),
      );
    }

    const unreachable = new IndexBook({
      trusted: true,
      user: userOf('uv', {
        address: `https://${USER}:${SECRET}@127.0.0.1:1/${SECRET}/simple`,
        default: true,
        origin: 'environment',
      }),
    });

    outputs.push(
      await failure(
        unreachable.page(
          keyOf(unreachable.user('uv').default ?? { reason: 'none' }),
          'alpha',
          http,
        ),
      ),
    );

    assert.match(outputs[0] ?? '', /could not be read as a Simple API page/u);
    assert.match(outputs[1] ?? '', /answered 500 for alpha/u);
    assert.match(outputs[2] ?? '', /did not accept the credential\.$/u);
    assert.match(outputs[3] ?? '', /^127\.0\.0\.1:1 could not be asked/u);
    assertNoLeak(LEAK, { outputs });
  });

  it('does not use a credential that cannot be one header value', () => {
    const cases: [string, string][] = [
      ['line\nbreak', 'pw'],
      ['user', 'pw\r\nX-Injected: 1'],
      ['user:colon', 'pw'],
      ['user', 'x'.repeat(5000)],
      ['nul\u0000', 'pw'],
    ];

    for (const [username, password] of cases) {
      const book = new IndexBook({
        trusted: true,
        user: userOf('uv', {
          address: 'https://corp.example.test/simple',
          credential: { password, username },
          default: true,
          name: 'corp',
          origin: 'environment',
        }),
      });
      const [, row] = book.sources([]);

      assert.equal(row?.credentialSet, false, JSON.stringify(username));
      assert.match(row?.reason ?? '', /cannot be sent as one header/u);
    }
  });

  it('asks nothing of an address that is not https or this machine, a folder, or one with a query', async () => {
    const calls: string[] = [];
    const recording: HttpClient = (url) => {
      calls.push(url);
      return Promise.reject(new Error('should not be asked'));
    };
    const book = new IndexBook({
      trusted: true,
      user: userOf(
        'pip',
        { address: 'http://corp.example.test/simple', default: true, origin: 'file' },
        { address: '/srv/wheels', default: false, origin: 'file' },
        {
          address: `https://corp.example.test/simple?token=${SECRET}`,
          default: false,
          origin: 'file',
        },
        { address: 'ftp://corp.example.test/simple', default: false, origin: 'environment' },
      ),
    });
    const rows = book.sources([]).slice(1);

    assert.deepEqual(
      rows.map((row) => [row.queried, row.place]),
      [
        [false, 'corp.example.test'],
        [false, undefined],
        [false, 'corp.example.test'],
        [false, undefined],
      ],
    );

    for (const row of rows) {
      await assert.rejects(book.page(row.key, 'alpha', recording), /is not asked/u);
    }

    assert.deepEqual(calls, []);
    assertNoLeak(LEAK, { rows });
  });

  it('knows PyPI by its address, whoever names it, and holds no credential for it', () => {
    const book = new IndexBook({
      trusted: true,
      user: userOf('pip', {
        address: `https://${USER}:${SECRET}@pypi.org/simple`,
        default: true,
        origin: 'environment',
      }),
    });

    assert.deepEqual(book.user('pip').default, { key: 'pypi', label: 'PyPI' });
    assert.deepEqual(
      book.sources([]).map((row) => [row.key, row.credentialSet]),
      [['pypi', false]],
    );
  });

  it('does not take "no such package" for an answer from an index asked without the credential its tool would send', async () => {
    // The index answers 404, not 401, to a request it does not recognise, as some private ones do.
    const hidden = `${index.origin}/hidden`;
    const asked: string[] = [];
    const pypi = (): Promise<IndexListing> => {
      asked.push('pypi');
      return Promise.resolve({ truncated: false, versions: [] });
    };
    const cases: [string, IndexBook, string][] = [];

    // A workspace index whose name the user's environment holds a credential for, which uv and
    // Poetry would send there and this view does not.
    for (const tool of ['uv', 'poetry'] as const) {
      const book = new IndexBook({
        trusted: true,
        user: { ...NO_USER_CONFIGURATION, namedCredentials: [`${tool}:CORP_INDEX`] },
      });

      cases.push([
        `a name-keyed credential (${tool})`,
        book,
        keyOf(book.declare({ address: hidden, kind: 'Index', name: 'corp-index', tool }, FILE)),
      ]);
    }

    // A workspace address with a user name and password in it, which were dropped.
    const dropped = new IndexBook({ trusted: true, user: NO_USER_CONFIGURATION });

    cases.push([
      'a credential in a workspace address',
      dropped,
      keyOf(
        dropped.declare(
          { address: withUserInfo(index.origin, '/hidden'), kind: 'Index', tool: 'uv' },
          FILE,
        ),
      ),
    ]);

    // The user's own index, in a workspace that is not trusted, where its credential is not sent.
    const untrusted = new IndexBook({
      trusted: false,
      user: userOf('uv', {
        address: withUserInfo(index.origin, '/hidden'),
        default: false,
        origin: 'environment',
      }),
    });

    cases.push([
      'an untrusted workspace',
      untrusted,
      keyOf(untrusted.user('uv').others[0] ?? { reason: 'none' }),
    ]);

    for (const [what, book, key] of cases) {
      const refused = await failure(
        askRoute([[key], ['pypi']], 'secret-thing', (stage) =>
          stage === 'pypi' ? pypi() : book.page(stage, 'secret-thing', http),
        ),
      );

      assert.match(refused, /without the credential.*no other index is asked/u, what);
      assert.match(book.sources([]).at(-1)?.reason ?? '', /credential/u, what);
      assertNoLeak(LEAK, { refused, sources: book.sources([]) }, what);
    }

    assert.deepEqual(asked, [], 'PyPI never hears the name');

    // An index nothing suggests a credential for is believed, as the tool believes it.
    const open = new IndexBook({ trusted: true, user: NO_USER_CONFIGURATION });
    const openKey = keyOf(
      open.declare({ address: hidden, kind: 'Index', name: 'corp-index', tool: 'uv' }, FILE),
    );

    await askRoute([[openKey], ['pypi']], 'requests', (stage) =>
      stage === 'pypi' ? pypi() : open.page(stage, 'requests', http),
    );
    assert.deepEqual(asked, ['pypi']);
  });

  it('asks nothing for a lookup key that is not a package and the keys of a route', async () => {
    const calls: string[] = [];
    const lookups = new IndexLookups(
      (url) => {
        calls.push(url);
        return Promise.reject(new Error('should not be asked'));
      },
      {
        versions: (name) => {
          calls.push(name);
          return Promise.reject(new Error('should not be asked'));
        },
      },
    );
    const book = new IndexBook({
      trusted: true,
      user: userOf('uv', {
        address: `${index.origin}/simple`,
        default: true,
        origin: 'environment',
      }),
    });

    for (const key of [
      '../../etc/passwd@i1',
      'alpha@i1;x',
      'alpha@pypi>>i1',
      'alpha@',
      'alpha@i1,',
      'alpha@https://evil.example.test/',
      '@i1',
      'al pha',
      'alpha@i1@i1',
      '',
    ]) {
      await assert.rejects(lookups.versions(book, key), /not a lookup this view makes/u, key);
    }

    assert.deepEqual(calls, []);
  });

  it('says when the user’s own configuration has put another index in PyPI’s place', () => {
    const replaces = (user: UserConfiguration): boolean =>
      new IndexBook({ trusted: false, user }).replacesPyPi;
    const corp = { address: 'https://corp.example.test/simple', origin: 'file' } as const;

    assert.equal(replaces(NO_USER_CONFIGURATION), false);
    assert.equal(replaces(userOf('uv', { ...corp, default: false })), false, 'an extra index');
    assert.equal(replaces(userOf('uv', { ...corp, default: true })), true);
    assert.equal(replaces(userOf('pip', { ...corp, default: true })), true);
    assert.equal(
      replaces(
        userOf('pip', { address: 'https://pypi.org/simple/', default: true, origin: 'file' }),
      ),
      false,
      'PyPI named as the default is PyPI',
    );
    assert.equal(
      replaces(userOf('pip', { address: '/srv/wheels', default: true, origin: 'file' })),
      true,
      'one that cannot be asked still replaces it',
    );
  });

  it('keeps an answer until Refresh, asks again after a failure, and again when the credential changes', async () => {
    const pypi = { versions: () => Promise.reject(new NotFoundError('alpha')) };
    const lookups = new IndexLookups(http, pypi);
    const bookWith = (password: string): IndexBook =>
      new IndexBook({
        trusted: true,
        user: userOf('uv', {
          address: `${index.origin}/private`,
          credential: { password, username: USER },
          default: true,
          name: 'corp',
          origin: 'environment',
        }),
      });
    const right = bookWith(SECRET);

    await lookups.versions(right, 'alpha@i1');
    await lookups.versions(right, 'alpha@i1');
    assert.equal(index.requests.length, 1);

    await assert.rejects(lookups.versions(bookWith('wrong'), 'alpha@i1'), /did not accept/u);
    await assert.rejects(lookups.versions(bookWith('wrong'), 'alpha@i1'), /did not accept/u);
    assert.equal(index.requests.length, 3, 'a failure is not kept');

    lookups.expire();
    await lookups.versions(right, 'alpha@i1');
    assert.equal(index.requests.length, 4);
    await assert.rejects(lookups.versions(undefined, 'alpha@i1'), /still being read/u);
  });
});

describe('asking the indexes of a route', () => {
  const listing = (...versions: string[]): IndexListing => ({
    truncated: false,
    versions: versions.map((version) => ({ version, wheel: true, yanked: false })),
  });
  const answers =
    (known: Readonly<Record<string, IndexListing | Error>>, asked: string[] = []) =>
    (key: string): Promise<IndexListing> => {
      asked.push(key);
      const answer = known[key];

      return answer instanceof Error || answer === undefined
        ? Promise.reject(answer ?? new NotFoundError('alpha'))
        : Promise.resolve(answer);
    };

  it('stops at the first stage that has the package, so a later index never hears its name', async () => {
    const asked: string[] = [];
    const found = await askRoute(
      [['i1'], ['pypi']],
      'alpha',
      answers({ i1: listing('1.0.0'), pypi: listing('9.0.0') }, asked),
    );

    assert.deepEqual(
      found.versions.map((entry) => entry.version),
      ['1.0.0'],
    );
    assert.deepEqual(asked, ['i1']);
  });

  it('goes on to the next stage only for a package the first does not have', async () => {
    const found = await askRoute([['i1'], ['pypi']], 'alpha', answers({ pypi: listing('9.0.0') }));

    assert.deepEqual(
      found.versions.map((entry) => entry.version),
      ['9.0.0'],
    );
    await assert.rejects(askRoute([['i1'], ['i2']], 'alpha', answers({})), NotFoundError);
  });

  it('merges the indexes of one stage, newest first, the first to list a version speaking for it', async () => {
    const found = await askRoute(
      [['i1', 'i2']],
      'alpha',
      answers({
        i1: { truncated: true, versions: [{ version: '1.0.0', wheel: false, yanked: true }] },
        i2: listing('1.10.0', '1.0.0', '1.2.0'),
      }),
    );

    assert.deepEqual(found, {
      truncated: true,
      versions: [
        { version: '1.10.0', wheel: true, yanked: false },
        { version: '1.2.0', wheel: true, yanked: false },
        { version: '1.0.0', wheel: false, yanked: true },
      ],
    });
  });

  it('fails as a whole when an index fails: never "missing", and never the next index instead', async () => {
    const asked: string[] = [];

    await assert.rejects(
      askRoute(
        [['i1'], ['pypi']],
        'alpha',
        answers({ i1: new Error('boom'), pypi: listing('1') }, asked),
      ),
      /boom/u,
    );
    assert.deepEqual(asked, ['i1'], 'PyPI is not asked for a name a private index failed on');
    await assert.rejects(
      askRoute([['i1', 'i2']], 'alpha', answers({ i1: listing('1'), i2: new Error('boom') })),
      /boom/u,
    );
  });
});
