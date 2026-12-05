import assert from 'node:assert/strict';
import { inspect } from 'node:util';

import type { HttpClient } from '../../../../src/family/extension/http';
import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import { buildSources, openProxyAccess } from '../extension/goSources';
import type { OpenOptions } from '../extension/goSources';
import type { ProjectSummary } from '../shared/model';

const SECRET = 'PLANTED-src-pw-91ab';
const LEAK = leakPattern(SECRET, `deploy:${SECRET}`, 'deploy', 'YWxpY2U');
const HOME = '/home/me';
const NETRC = `machine 127.0.0.1:9000 login deploy password ${SECRET}\n`;
const USER_ENV_FILE = '/home/me/.config/go/env';

const answered: { url: string; headers?: Record<string, string> }[] = [];
const http: HttpClient = (url, options) => {
  answered.push({ url, ...(options?.headers ? { headers: { ...options.headers } } : {}) });
  return Promise.resolve({
    json: () => Promise.resolve({}),
    status: 404,
    text: () => Promise.resolve(''),
  });
};

function options(
  env: Record<string, string>,
  files: Record<string, string>,
  trusted = true,
): OpenOptions {
  return {
    env,
    home: HOME,
    http,
    platform: 'linux',
    readFile: (file) => Promise.resolve(files[file]),
    trusted,
  };
}

const project = (name: string, ...paths: string[]): ProjectSummary =>
  ({
    canCreateLock: false,
    indirectCount: 0,
    lock: { kind: 'none' },
    name,
    notes: [],
    packages: paths.map((path) => ({
      baseline: 'v1.0.0',
      checksum: 'unknown',
      line: 1,
      path,
      pseudo: false,
    })),
    relativePath: `${name}/go.mod`,
    uri: `file:///${name}/go.mod`,
    vendored: false,
  }) as ProjectSummary;

describe('openProxyAccess', () => {
  it('reads the chain, the patterns and where each came from, from the user’s environment and file', async () => {
    const access = await openProxyAccess(
      options(
        { GOPRIVATE: 'corp.example/*' },
        { [USER_ENV_FILE]: 'GOPROXY=https://proxy.corp.example,direct\nGONOPROXY=gone.example\n' },
      ),
    );

    assert.deepEqual(
      access.facts.chain.entries.map((entry) => entry.kind),
      ['proxy', 'direct'],
    );
    assert.equal(access.facts.origins.GOPROXY, 'your own Go configuration');
    assert.equal(access.facts.origins.GOPRIVATE, 'the environment');
    assert.equal(access.facts.origins.GONOSUMDB, 'Go’s defaults');
    assert.equal(access.facts.goauth, 'netrc');
    assert.equal(access.facts.userFileExists, true);
    assert.equal(access.userEnvFile, USER_ENV_FILE);
    assert.equal(access.proxy.isPrivate('corp.example/x'), true);
    assert.equal(access.proxy.isPrivate('gone.example/x'), true);
  });

  it('sends the .netrc entry and a GOPROXY user name only in a trusted workspace with GOAUTH netrc', async () => {
    const env = { GOPROXY: 'http://127.0.0.1:9000', NETRC: '/home/me/.netrc' };
    const files = { '/home/me/.netrc': NETRC };

    for (const [label, opts, from] of [
      ['trusted', options(env, files), '.netrc'],
      ['untrusted', options(env, files, false), undefined],
      ['GOAUTH off', options({ ...env, GOAUTH: 'off' }, files), undefined],
      [
        'GOAUTH a program',
        options({ ...env, GOAUTH: `/usr/bin/helper ${SECRET}` }, files),
        undefined,
      ],
    ] as const) {
      const access = await openProxyAccess(opts);
      const entry = access.facts.chain.entries[0];

      assert.equal(entry?.kind === 'proxy' ? entry.credentialFrom : 'none', from, label);
    }

    const inline = await openProxyAccess(
      options({ GOPROXY: `http://deploy:${SECRET}@127.0.0.1:9000` }, {}),
    );
    const entry = inline.facts.chain.entries[0];

    assert.equal(entry?.kind === 'proxy' ? entry.credentialFrom : 'none', 'GOPROXY');
  });

  it('does not read the .netrc at all when Go would not use it', async () => {
    const read: string[] = [];

    for (const opts of [
      options({ GOPROXY: 'http://127.0.0.1:9000', GOAUTH: 'off' }, {}),
      options({ GOPROXY: 'http://127.0.0.1:9000', GOAUTH: 'git /x' }, {}, false),
    ]) {
      await openProxyAccess({
        ...opts,
        readFile: (file) => {
          read.push(file);
          return Promise.resolve(undefined);
        },
      });
    }

    assert.ok(!read.some((file) => file.endsWith('.netrc')), read.join(','));
  });

  it('prints nothing of a credential, whichever way the result is looked at', async () => {
    const access = await openProxyAccess(
      options(
        {
          GOAUTH: 'netrc',
          GOPROXY: `http://deploy:${SECRET}@127.0.0.1:9000,http://127.0.0.1:9001`,
          NETRC: '/home/me/.netrc',
        },
        { '/home/me/.netrc': `machine 127.0.0.1:9001 login alice password ${SECRET}\n` },
      ),
    );
    const rows = buildSources(access.facts, []);

    assertNoLeak(LEAK, {
      facts: JSON.stringify(access.facts),
      inspectedFacts: inspect(access.facts, { depth: 10, showHidden: true }),
      inspectedProxy: inspect(access.proxy, { depth: 10, showHidden: true }),
      rows: JSON.stringify(rows),
    });
  });
});

describe('buildSources', () => {
  const build = async (
    env: Record<string, string>,
    projects: ProjectSummary[] = [],
    trusted = true,
  ) =>
    buildSources(
      (await openProxyAccess(options(env, { [USER_ENV_FILE]: 'GOSUMDB=off\n' }, trusted))).facts,
      projects,
    );

  it('lists each proxy by host in order, then direct and off, saying what happens after each', async () => {
    const rows = await build({
      GOPROXY: 'https://a.example,https://b.example|direct,off',
    });

    assert.deepEqual(
      rows.slice(0, 4).map((row) => [row.kind, row.name, row.queried]),
      [
        ['proxy', 'a.example', true],
        ['proxy', 'b.example', true],
        ['direct', 'direct', false],
        ['off', 'off', false],
      ],
    );
    assert.match(rows[0]?.reason ?? '', /404 or 410/u);
    assert.match(rows[1]?.reason ?? '', /fails in any way/u);
    assert.match(rows[2]?.reason ?? '', /never asks it/u);
    assert.match(rows[0]?.origin ?? '', /GOPROXY, from the environment/u);
  });

  it('says what a proxy it does not use is without showing the address', async () => {
    const rows = await build({
      GOPROXY: `http://remote.example/${SECRET},https://ok.example/x?token=${SECRET}`,
    });

    assert.equal(rows[0]?.name, 'An entry that is not used');
    assert.equal(rows[0]?.queried, false);
    assert.match(rows[0]?.reason ?? '', /not https/u);
    assert.equal(rows[1]?.name, 'An entry that is not used');
    assertNoLeak(LEAK, { rows: JSON.stringify(rows) });
    assert.doesNotMatch(JSON.stringify(rows), /remote\.example|ok\.example/u);
  });

  it('lists each pattern with how many of the workspace’s modules it covers, and which', async () => {
    const rows = await build(
      { GONOPROXY: 'github.com/acme/*', GOPRIVATE: 'corp.example,*.internal.example' },
      [
        project('app', 'corp.example/lib', 'github.com/acme/tools', 'github.com/other/x'),
        project('lib', 'corp.example/lib/v2', 'a.internal.example/y'),
      ],
    );
    const by = (kind: string, name: string) =>
      rows.find((row) => row.kind === kind && row.name === name);

    assert.deepEqual(by('private', 'corp.example')?.covers, [
      'corp.example/lib',
      'corp.example/lib/v2',
    ]);
    assert.equal(by('private', 'corp.example')?.coverCount, 2);
    assert.equal(by('private', '*.internal.example')?.coverCount, 1);
    assert.equal(by('noproxy', 'github.com/acme/*')?.coverCount, 1);
  });

  it('names every module a pattern covers, for the view to put behind Show all', async () => {
    const modules = Array.from({ length: 12 }, (_, index) => `corp.example/m${String(index)}`);
    const rows = await build({ GOPRIVATE: 'corp.example' }, [project('app', ...modules)]);
    const row = rows.find((candidate) => candidate.kind === 'private');

    assert.equal(row?.coverCount, 12);
    assert.deepEqual(row?.covers, modules);
  });

  it('cuts a very long pattern list and a very long pattern', async () => {
    const rows = await build({
      GOPRIVATE: `${'x'.repeat(5000)},${Array.from({ length: 500 }, (_, index) => `p${String(index)}.example`).join(',')}`,
    });
    const patterns = rows.filter((row) => row.kind === 'private');

    assert.ok(patterns.length <= 100);
    assert.ok(patterns.every((row) => row.name.length <= 200));
  });

  it('marks what the user’s own go env file holds as one Open can show, and nothing else', async () => {
    const rows = await buildSources(
      (
        await openProxyAccess(
          options(
            { GOPRIVATE: 'env.example' },
            { [USER_ENV_FILE]: 'GOPROXY=https://file.example\nGONOPROXY=file.example\n' },
          ),
        )
      ).facts,
      [],
    );
    const open = rows.filter((row) => row.userFile).map((row) => row.name);

    assert.deepEqual(open, ['file.example', 'file.example']);
  });

  it('ends with where credentials come from, in words that depend on trust and GOAUTH', async () => {
    const last = async (env: Record<string, string>, trusted = true) =>
      (await build(env, [], trusted)).at(-1);

    assert.match((await last({}))?.reason ?? '', /\.netrc.*follows no redirect.*never run/u);
    assert.match(
      (await last({}, false))?.reason ?? '',
      /None is sent while this workspace is not trusted/u,
    );
    assert.match((await last({ GOAUTH: 'off' }))?.reason ?? '', /no credential is used/u);
    assert.match((await last({ GOAUTH: 'git /x' }))?.reason ?? '', /this view never does/u);
    assert.doesNotMatch(JSON.stringify(await last({ GOAUTH: `git ${SECRET}` })), /PLANTED/u);
  });
});

describe('a proxy asked without the credential Go would send (GO-1)', () => {
  const CORP = 'goproxy.corp.example';
  const PRIVATE_PATH = 'corp.example/internal/billing';
  const NETRC_FILE = '/home/me/.netrc';

  async function lookUp(
    env: Record<string, string>,
    files: Record<string, string>,
    trusted: boolean,
  ): Promise<{ readonly asked: string[]; readonly error: unknown; readonly headers: string[] }> {
    const asked: string[] = [];
    const headers: string[] = [];
    const answering: HttpClient = (url, requestOptions) => {
      asked.push(new URL(url).host);
      headers.push(JSON.stringify(requestOptions?.headers ?? {}));
      return Promise.resolve({
        json: () => Promise.resolve({}),
        status: new URL(url).host === CORP ? 404 : 200,
        text: () => Promise.resolve('v1.0.0\n'),
      });
    };
    const access = await openProxyAccess({ ...options(env, files, trusted), http: answering });
    let error: unknown;

    try {
      await access.proxy.versions(PRIVATE_PATH);
    } catch (caught) {
      error = caught;
    }

    return { asked, error, headers };
  }

  const message = (error: unknown): string => (error instanceof Error ? error.message : '');

  it('does not believe a 404 from a proxy whose GOPROXY password is withheld before trust, and asks no later proxy', async () => {
    const result = await lookUp(
      { GOPROXY: `https://alice:${SECRET}@${CORP},https://proxy.golang.org,direct` },
      {},
      false,
    );

    assert.ok(result.asked.length > 0);
    assert.ok(
      result.asked.every((host) => host === CORP),
      result.asked.join(','),
    );
    assert.match(message(result.error), /goproxy\.corp\.example answered 404/u);
    assert.match(message(result.error), /trust this workspace/u);
    assert.match(message(result.error), /no later proxy is asked/u);
    assertNoLeak(LEAK, {
      error: `${message(result.error)}\n${String((result.error as Error | undefined)?.stack)}`,
      headers: result.headers,
    });
  });

  it('does not believe a 404 from a proxy the user’s .netrc has an entry for, before trust', async () => {
    const result = await lookUp(
      { GOPROXY: `https://${CORP},https://proxy.golang.org`, NETRC: NETRC_FILE },
      { [NETRC_FILE]: `machine ${CORP} login alice password ${SECRET}\n` },
      false,
    );

    assert.ok(
      result.asked.every((host) => host === CORP),
      result.asked.join(','),
    );
    assert.match(message(result.error), /your \.netrc/u);
    assertNoLeak(LEAK, { error: message(result.error), headers: result.headers });
  });

  it('does not believe a 404 when trusted but GOAUTH runs a program, which this view never does', async () => {
    const result = await lookUp(
      { GOAUTH: 'git /srv', GOPROXY: `https://${CORP}|https://proxy.golang.org` },
      {},
      true,
    );

    assert.ok(
      result.asked.every((host) => host === CORP),
      result.asked.join(','),
    );
    assert.match(message(result.error), /GOAUTH/u);
  });

  it('does not believe a 404 when trusted and the GOPROXY password cannot be sent as one header', async () => {
    const result = await lookUp(
      { GOPROXY: `https://alice:bad%0D${SECRET}@${CORP},https://proxy.golang.org` },
      {},
      true,
    );

    assert.ok(
      result.asked.length > 0 && result.asked.every((host) => host === CORP),
      result.asked.join(','),
    );
    assertNoLeak(LEAK, { error: message(result.error), headers: result.headers });
  });

  it('still goes on after a 404 from a proxy Go would ask without a credential too', async () => {
    const untrusted = await lookUp(
      { GOPROXY: `https://${CORP},https://proxy.golang.org`, NETRC: NETRC_FILE },
      { [NETRC_FILE]: 'machine other.example login alice password x\n' },
      false,
    );
    const sent = await lookUp(
      { GOPROXY: `https://alice:${SECRET}@${CORP},https://proxy.golang.org` },
      {},
      true,
    );

    for (const result of [untrusted, sent]) {
      assert.equal(result.error, undefined);
      assert.ok(result.asked.includes('proxy.golang.org'));
    }
  });

  it('says on the proxy’s Sources row that its 404 is not taken for an answer', async () => {
    const access = await openProxyAccess(
      options(
        { GOPROXY: `https://alice:${SECRET}@${CORP},https://proxy.golang.org,direct` },
        {},
        false,
      ),
    );
    const rows = buildSources(access.facts, []);

    assert.match(rows[0]?.reason ?? '', /not taken for an answer/u);
    assert.match(rows[1]?.reason ?? '', /404 or 410, the next is asked/u);
    assertNoLeak(LEAK, { rows: JSON.stringify(rows) });
  });
});
