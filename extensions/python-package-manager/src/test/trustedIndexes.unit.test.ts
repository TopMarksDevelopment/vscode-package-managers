import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import { parseNetrc } from '../../../../src/family/extension/netrc';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { json, serve } from '../../../../src/family/test/support/localServer';
import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import { askRoute, IndexBook } from '../extension/indexes';
import type { IndexDeclaration } from '../extension/indexes';
import type { InspectedSetting } from '../extension/ownSettings';
import {
  CREDENTIAL_SETTINGS,
  readCredentialSettings,
  TrustedHosts,
} from '../extension/ownSettings';
import type { IndexListing } from '../extension/pypi';
import type { UserConfiguration } from '../extension/userConfig';
import { NO_USER_CONFIGURATION, readUserConfiguration } from '../extension/userConfig';

/**
 * Where the user's own credential goes once the settings that widen it exist: `trustedIndexHosts`,
 * `useNetrc`, and what they unlock (the name-keyed variables and Poetry's `auth.toml` for an index
 * a project's own file declares). Every server is on this machine and every secret is fake.
 */
const SECRET = 'PLANTED-pw-S3CR3T-41bc-frotz';
const USER = 'deploy-PLANTED-name';
const NETRC_SECRET = 'PLANTED-netrc-S3CR3T-0e0e-gnusto';
const LEAK = leakPattern(SECRET, USER, NETRC_SECRET, `${USER}:${SECRET}`);
const basicOf = (user: string, password: string): string =>
  `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
const BASIC = basicOf(USER, SECRET);
const NETRC_BASIC = basicOf('netrc-user', NETRC_SECRET);
const FILE = { display: 'app/pyproject.toml', uri: '/ws/app/pyproject.toml' };
const LOCK = { display: 'app/poetry.lock', uri: '/ws/app/poetry.lock' };
const http = createFetchHttpClient('top-marks-python-package-manager/test');
const HOME = '/home/someone';

const keyOf = (declared: { key: string } | { reason: string }): string =>
  'key' in declared ? declared.key : assert.fail(declared.reason);
const failure = async (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => assert.fail('expected a failure'),
    (error: unknown) => toErrorMessage(error),
  );
const trust = (...hosts: string[]): TrustedHosts => new TrustedHosts(hosts);

/** The user's own configuration as the extension reads it, from an environment and files given here. */
const userWith = (
  env: Readonly<Record<string, string>>,
  files: Readonly<Record<string, string>> = {},
  read = { namedCredentials: true, netrc: true },
): Promise<UserConfiguration> =>
  readUserConfiguration({
    env,
    home: HOME,
    platform: 'linux',
    optional: read,
    readFile: (file) => Promise.resolve(files[file]),
  });

describe('a credential for an index a project’s own file declares', () => {
  let index: LocalServer;
  let decoy: LocalServer;

  beforeEach(async () => {
    const handler =
      (wanted: readonly string[]) =>
      (request: IncomingMessage, response: ServerResponse): void => {
        if ((request.url ?? '').startsWith('/moved/')) {
          response.writeHead(302, { location: `${decoy.origin}/simple/alpha/` }).end();
        } else if (request.url !== '/simple/alpha/') {
          response.writeHead(404).end();
        } else if (wanted.includes(request.headers.authorization ?? '')) {
          json(response, { files: [{ filename: 'alpha-3.0.0-py3-none-any.whl' }] });
        } else {
          response.writeHead(401).end();
        }
      };

    index = await serve(handler([BASIC, NETRC_BASIC]));
    decoy = await serve(handler([]));
  });

  afterEach(async () => {
    await index.close();
    await decoy.close();
  });

  const corp = (
    tool: 'poetry' | 'uv',
    server: LocalServer,
    path = '/simple',
  ): IndexDeclaration => ({
    address: `${server.origin}${path}`,
    kind: 'Index',
    name: 'corp-index',
    tool,
  });
  const NAMED: Readonly<Record<'poetry' | 'uv', Readonly<Record<string, string>>>> = {
    poetry: {
      POETRY_HTTP_BASIC_CORP_INDEX_PASSWORD: SECRET,
      POETRY_HTTP_BASIC_CORP_INDEX_USERNAME: USER,
    },
    uv: { UV_INDEX_CORP_INDEX_PASSWORD: SECRET, UV_INDEX_CORP_INDEX_USERNAME: USER },
  };

  it('is sent nothing while its host is not on the user’s list', async () => {
    for (const tool of ['uv', 'poetry'] as const) {
      for (const trustedHosts of [
        trust(),
        // Another host, another port of this one, and a name that only ends like it.
        trust(`${decoy.host.split(':')[0] ?? ''}:1`, 'example.test:', `x${index.host}`),
      ]) {
        const book = new IndexBook({
          trusted: true,
          trustedHosts,
          user: await userWith(NAMED[tool]),
        });
        const key = keyOf(book.declare(corp(tool, index), FILE));

        assert.match(await failure(book.page(key, 'alpha', http)), /needs a credential/u, tool);
        assert.ok(
          index.requests.every((request) => request.authorization === undefined),
          tool,
        );

        const [row] = book.sources([]).slice(-1);

        assert.equal(row?.credentialSet, false);
        assert.match(row?.reason ?? '', /sent only to an index your own configuration declares/u);
        assertNoLeak(LEAK, { shown: book.sources([]) }, tool);
      }
    }
  });

  it('is sent the user’s name-keyed credential once its host is on the list', async () => {
    for (const tool of ['uv', 'poetry'] as const) {
      const book = new IndexBook({
        trusted: true,
        trustedHosts: trust(index.host),
        user: await userWith(NAMED[tool]),
      });
      const key = keyOf(book.declare(corp(tool, index), FILE));
      const listing = await book.page(key, 'alpha', http);

      assert.deepEqual(
        listing.versions.map((entry) => entry.version),
        ['3.0.0'],
        tool,
      );
      assert.equal(index.requests.at(-1)?.authorization, BASIC, tool);

      const [row] = book.sources([]).slice(-1);

      assert.equal(row?.credentialSet, true);
      assert.match(
        row?.reason ?? '',
        /Its host is in topMarksPythonPackageManager\.trustedIndexHosts/u,
      );
      assertNoLeak(LEAK, { shown: book.sources([]) }, tool);
    }
  });

  it('is sent what Poetry’s own auth.toml holds for its name, by the name as written', async () => {
    const files = {
      [`${HOME}/.config/pypoetry/auth.toml`]: [
        '[http-basic.corp-index]',
        `username = "${USER}"`,
        `password = "${SECRET}"`,
        '[http-basic.CORP_INDEX]',
        'username = "another"',
        'password = "entry"',
      ].join('\n'),
    };
    const listed = new IndexBook({
      trusted: true,
      trustedHosts: trust(index.host),
      user: await userWith({}, files),
    });

    await listed.page(keyOf(listed.declare(corp('poetry', index), FILE)), 'alpha', http);
    assert.equal(index.requests.at(-1)?.authorization, BASIC);

    // uv has no such file: the entry is Poetry's, and is not lent to an index of uv's.
    const uv = new IndexBook({
      trusted: true,
      trustedHosts: trust(index.host),
      user: await userWith({}, files),
    });

    await uv.page(keyOf(uv.declare(corp('uv', index), FILE)), 'alpha', http).catch(() => undefined);
    assert.equal(index.requests.at(-1)?.authorization, undefined);

    // Not on the list: nothing is sent, and the row says the tool would have sent one.
    const unlisted = new IndexBook({ trusted: true, user: await userWith({}, files) });
    const key = keyOf(unlisted.declare(corp('poetry', index), FILE));

    await unlisted.page(key, 'alpha', http).catch(() => undefined);
    assert.equal(index.requests.at(-1)?.authorization, undefined);
    assert.match(unlisted.sources([]).at(-1)?.reason ?? '', /asked without the credential/u);
  });

  it('does not read auth.toml, .netrc or the values of the variables unless a setting asks', async () => {
    const opened: string[] = [];
    const user = await readUserConfiguration({
      env: NAMED.poetry,
      home: HOME,
      platform: 'linux',
      readFile: (file) => {
        opened.push(file);
        return Promise.resolve(undefined);
      },
    });

    // Poetry's config.toml holds no password; it is read for its repositories' addresses.
    assert.ok(
      opened.every((file) => /pip\.conf$|uv\.toml$|pypoetry\/config\.toml$/u.test(file)),
      opened.join(', '),
    );
    assert.equal(user.named, undefined);
    assert.equal(user.netrc, undefined);
    assert.equal(user.keyring, undefined);
    // The names are still known, so the index's "no such package" is not taken for an answer.
    assert.deepEqual(user.namedCredentials, ['poetry:CORP_INDEX']);
  });

  it('sends nothing in a workspace that is not trusted, listed or not', async () => {
    const book = new IndexBook({
      trusted: false,
      trustedHosts: trust(index.host),
      user: await userWith(NAMED.uv),
    });

    assert.ok('reason' in book.declare(corp('uv', index), FILE));
    assert.deepEqual(index.requests, []);
  });

  it('never uses what the file itself wrote into the address, listed or not', async () => {
    const book = new IndexBook({
      trusted: true,
      trustedHosts: trust(index.host),
      user: NO_USER_CONFIGURATION,
    });
    const key = keyOf(
      book.declare(
        {
          ...corp('uv', index),
          address: index.origin.replace('://', `://${USER}:${SECRET}@`) + '/simple',
        },
        FILE,
      ),
    );

    await book.page(key, 'alpha', http).catch(() => undefined);
    assert.equal(index.requests.at(-1)?.authorization, undefined);
  });

  it('follows no redirect with a credential sent on the list’s word', async () => {
    const book = new IndexBook({
      trusted: true,
      trustedHosts: trust(index.host),
      user: await userWith(NAMED.uv),
    });
    const key = keyOf(book.declare(corp('uv', index, '/moved'), FILE));
    const refused = await failure(book.page(key, 'alpha', http));

    assert.match(refused, /redirect, and a credential is never sent on/u);
    assert.equal(index.requests.at(-1)?.authorization, BASIC);
    assert.deepEqual(decoy.requests, []);
    assertNoLeak(LEAK, { shown: refused });
  });

  it('is not sent over plain http to another machine, whatever the list says', async () => {
    const book = new IndexBook({
      trusted: true,
      trustedHosts: trust('pkgs.example.test:', 'pkgs.example.test:80'),
      user: await userWith(NAMED.uv),
    });
    const declared = book.declare(
      { address: 'http://pkgs.example.test/simple', kind: 'Index', name: 'corp-index', tool: 'uv' },
      FILE,
    );

    assert.ok('reason' in declared);
    assert.match('reason' in declared ? declared.reason : '', /plain http to another machine/u);
  });

  it('gives the credential to the address a lock names when a named source declares the same one, in either order', async () => {
    for (const lockFirst of [true, false]) {
      const book = new IndexBook({
        trusted: true,
        trustedHosts: trust(index.host),
        user: await userWith(NAMED.poetry),
      });
      const fromLock = (): string =>
        keyOf(
          book.declare(
            { address: `${index.origin}/simple/`, kind: 'Named by a lock', tool: 'poetry' },
            LOCK,
          ),
        );
      const fromSource = (): string => keyOf(book.declare(corp('poetry', index), FILE));
      const keys = lockFirst ? [fromLock(), fromSource()] : [fromSource(), fromLock()];

      assert.equal(keys[0], keys[1]);
      await book.page(keys[0] ?? '', 'alpha', http);
      assert.equal(index.requests.at(-1)?.authorization, BASIC, String(lockFirst));
      assert.equal(book.sources([]).length, 2, 'PyPI and the one index');
    }
  });

  it('marks an unlisted address a lock named first, once a source with a credential names it', async () => {
    const book = new IndexBook({ trusted: true, user: await userWith(NAMED.poetry) });
    const key = keyOf(
      book.declare(
        { address: `${index.origin}/hidden/`, kind: 'Named by a lock', tool: 'poetry' },
        LOCK,
      ),
    );

    assert.equal(key, keyOf(book.declare(corp('poetry', index, '/hidden'), FILE)));

    const asked: string[] = [];
    const refused = await failure(
      askRoute([[key], ['pypi']], 'secret-thing', (stage): Promise<IndexListing> => {
        asked.push(stage);
        return stage === 'pypi'
          ? Promise.resolve({ truncated: false, versions: [] })
          : book.page(stage, 'secret-thing', http);
      }),
    );

    assert.match(refused, /without the credential.*no other index is asked/u);
    assert.deepEqual(asked, [key], 'PyPI never hears the name');
  });
});

describe('the user’s .netrc', () => {
  let index: LocalServer;

  beforeEach(async () => {
    index = await serve((request, response) => {
      if (request.url === '/hidden/alpha/') {
        response.writeHead(404).end();
      } else if (request.headers.authorization === NETRC_BASIC) {
        json(response, { files: [{ filename: 'alpha-3.0.0-py3-none-any.whl' }] });
      } else {
        response.writeHead(401).end();
      }
    });
  });

  afterEach(() => index.close());

  const netrc = (): string =>
    [
      'machine 127.0.0.1 login netrc-user',
      `  password ${NETRC_SECRET}`,
      'machine elsewhere.example.test login someone password other',
      `default login anyone password ${NETRC_SECRET}`,
    ].join('\n');
  const files = (): Readonly<Record<string, string>> => ({ [`${HOME}/.netrc`]: netrc() });
  const ownIndex = (path = '/simple'): Readonly<Record<string, string>> => ({
    UV_INDEX: `mine=${index.origin}${path}`,
  });

  it('is read from NETRC, else .netrc, else _netrc, and never from a path that is not absolute', async () => {
    const read = async (
      env: Readonly<Record<string, string>>,
      present: readonly string[],
    ): Promise<boolean> => {
      const user = await userWith(env, Object.fromEntries(present.map((file) => [file, netrc()])));

      return user.netrc?.authorization('127.0.0.1') === NETRC_BASIC;
    };

    assert.equal(await read({}, [`${HOME}/.netrc`]), true);
    assert.equal(await read({}, [`${HOME}/_netrc`]), true);
    assert.equal(await read({ NETRC: '/etc/own-netrc' }, ['/etc/own-netrc']), true);
    assert.equal(await read({ NETRC: '/etc/own-netrc' }, [`${HOME}/.netrc`]), false);
    assert.equal(await read({ NETRC: 'netrc' }, ['netrc', `${HOME}/.netrc`]), false);
    assert.equal(await read({}, []), false);
  });

  it('is not opened while the setting is off', async () => {
    const user = await userWith(ownIndex(), files(), { namedCredentials: true, netrc: false });
    const book = new IndexBook({ trusted: true, user });

    await book
      .page(keyOf(book.user('uv').others[0] ?? { reason: 'none' }), 'alpha', http)
      .catch(() => undefined);
    assert.equal(user.netrc, undefined);
    assert.equal(index.requests.at(-1)?.authorization, undefined);
  });

  it('is sent to an index the user’s own configuration declares, by its host, in a trusted workspace only', async () => {
    const trusted = new IndexBook({ trusted: true, user: await userWith(ownIndex(), files()) });
    const key = keyOf(trusted.user('uv').others[0] ?? { reason: 'none' });

    assert.deepEqual(
      (await trusted.page(key, 'alpha', http)).versions.map((entry) => entry.version),
      ['3.0.0'],
    );
    assert.equal(index.requests.at(-1)?.authorization, NETRC_BASIC);
    assert.match(
      trusted.sources([]).at(-1)?.reason ?? '',
      /entry of your \.netrc for 127\.0\.0\.1/u,
    );
    assertNoLeak(LEAK, { shown: trusted.sources([]) });

    const untrusted = new IndexBook({ trusted: false, user: await userWith(ownIndex(), files()) });
    const other = keyOf(untrusted.user('uv').others[0] ?? { reason: 'none' });

    await untrusted.page(other, 'alpha', http).catch(() => undefined);
    assert.equal(index.requests.at(-1)?.authorization, undefined);
    assert.match(untrusted.sources([]).at(-1)?.reason ?? '', /until the workspace is trusted/u);
  });

  it('does not stand in for a credential the user wrote for the index itself', async () => {
    const user = await userWith(
      { ...ownIndex(), UV_INDEX_MINE_PASSWORD: SECRET, UV_INDEX_MINE_USERNAME: USER },
      files(),
    );
    const book = new IndexBook({ trusted: true, user });

    await book
      .page(keyOf(book.user('uv').others[0] ?? { reason: 'none' }), 'alpha', http)
      .catch(() => undefined);
    assert.equal(index.requests.at(-1)?.authorization, BASIC);
  });

  it('goes to an index a project’s file declares only when its host is on the list', async () => {
    const declaration: IndexDeclaration = {
      address: `${index.origin}/simple`,
      kind: 'Supplemental source',
      name: 'corp',
      tool: 'poetry',
    };
    const unlisted = new IndexBook({ trusted: true, user: await userWith({}, files()) });

    await unlisted
      .page(keyOf(unlisted.declare(declaration, FILE)), 'alpha', http)
      .catch(() => undefined);
    assert.equal(index.requests.at(-1)?.authorization, undefined);
    assert.match(
      unlisted.sources([]).at(-1)?.reason ?? '',
      /your \.netrc holds for 127\.0\.0\.1, which is sent only to an index your own configuration declares, or one whose host is in/u,
    );

    const listed = new IndexBook({
      trusted: true,
      trustedHosts: trust(index.host),
      user: await userWith({}, files()),
    });

    await listed.page(keyOf(listed.declare(declaration, FILE)), 'alpha', http);
    assert.equal(index.requests.at(-1)?.authorization, NETRC_BASIC);
    assertNoLeak(LEAK, { shown: [listed.sources([]), unlisted.sources([])] });
  });

  it('keeps an unlisted index’s "no such package" from sending the name on to PyPI', async () => {
    const book = new IndexBook({ trusted: true, user: await userWith({}, files()) });
    const key = keyOf(
      book.declare({ address: `${index.origin}/hidden`, kind: 'Index', tool: 'uv' }, FILE),
    );
    const asked: string[] = [];
    const refused = await failure(
      askRoute([[key], ['pypi']], 'alpha', (stage): Promise<IndexListing> => {
        asked.push(stage);
        return stage === 'pypi'
          ? Promise.resolve({ truncated: false, versions: [] })
          : book.page(stage, 'alpha', http);
      }),
    );

    assert.match(refused, /without the credential your \.netrc holds/u);
    assert.deepEqual(asked, [key]);
    assertNoLeak(LEAK, { shown: refused });
  });

  it('uses no default entry, and no entry of another host', () => {
    const parsed = parseNetrc(netrc());

    assert.equal(parsed.authorization('pypi.org'), undefined);
    assert.equal(parsed.authorization('default'), undefined);
    assert.equal(parsed.authorization('127.0.0.1:8080'), undefined);
  });
});

describe('a workspace’s value for the settings', () => {
  it('has no effect on where a credential goes', async () => {
    const index = await serve((_request, response) => response.writeHead(401).end());

    try {
      const levels: Readonly<Record<string, InspectedSetting>> = {
        [CREDENTIAL_SETTINGS.netrc]: { workspaceFolderValue: true, workspaceValue: true },
        [CREDENTIAL_SETTINGS.trustedHosts]: {
          workspaceFolderValue: [index.host],
          workspaceValue: [index.host],
        },
      };
      const settings = readCredentialSettings((key) => levels[key]);
      // Exactly what the view does with the settings it read.
      const user = await userWith(
        { UV_INDEX_CORP_PASSWORD: SECRET, UV_INDEX_CORP_USERNAME: USER },
        { [`${HOME}/.netrc`]: `machine 127.0.0.1 login netrc-user password ${NETRC_SECRET}` },
        { namedCredentials: settings.trustedHosts.size > 0, netrc: settings.netrc },
      );
      const book = new IndexBook({ trusted: true, trustedHosts: settings.trustedHosts, user });
      const key = keyOf(
        book.declare(
          { address: `${index.origin}/simple`, kind: 'Index', name: 'corp', tool: 'uv' },
          FILE,
        ),
      );

      await book.page(key, 'alpha', http).catch(() => undefined);
      assert.equal(index.requests.length, 1);
      assert.equal(index.requests[0]?.authorization, undefined);
      assert.equal(user.netrc, undefined, 'the .netrc was not even opened');
      assert.equal(user.named, undefined, 'nor were the values of the variables');
    } finally {
      await index.close();
    }
  });
});
