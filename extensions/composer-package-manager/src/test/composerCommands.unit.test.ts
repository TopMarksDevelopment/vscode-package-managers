import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ComposerChange } from '../extension/composerCommands';
import { buildInvocation } from '../extension/composerCommands';
import { createComposerRunner } from '../extension/composerRunner';
import { StubComposer } from './support/stubComposer';

const QUIET = ['--no-interaction', '--no-ansi', '--no-progress'];
const FORBIDDEN = [
  '--ignore-platform-reqs',
  '--ignore-platform-req',
  '--with-all-dependencies',
  '--with-dependencies',
  '-W',
  '-w',
  '--no-plugins',
  '--no-scripts',
];

const require_ = (overrides: Partial<Extract<ComposerChange, { version: string }>> = {}) =>
  ({
    kind: 'runtime',
    name: 'psr/log',
    noUpdate: false,
    type: 'require',
    version: '3.0.2',
    ...overrides,
  }) satisfies ComposerChange;

const constrained = (
  constraint: string,
  overrides: Partial<Extract<ComposerChange, { constraint: string }>> = {},
): ComposerChange => ({
  constraint,
  kind: 'runtime',
  name: 'psr/log',
  noUpdate: false,
  type: 'require',
  ...overrides,
});

describe('buildInvocation', () => {
  it('requires name:^version, with the section stated and the caret added by the host', () => {
    assert.deepEqual(buildInvocation('/opt/composer', require_()), {
      args: ['require', ...QUIET, 'psr/log:^3.0.2'],
      command: '/opt/composer',
    });
    assert.deepEqual(buildInvocation('/opt/composer', require_({ kind: 'development' })).args, [
      'require',
      '--dev',
      ...QUIET,
      'psr/log:^3.0.2',
    ]);
  });

  it('writes the constraint without a v prefix, and keeps every part of the version', () => {
    for (const [version, constraint] of [
      ['v1.2.3', '^1.2.3'],
      ['1.2.3.4', '^1.2.3.4'],
      ['1.0.0-RC1', '^1.0.0-RC1'],
      ['2024.01.15', '^2024.01.15'],
      ['3', '^3'],
    ] as const) {
      assert.equal(
        buildInvocation('/opt/composer', require_({ version })).args.at(-1),
        `psr/log:${constraint}`,
        version,
      );
    }
  });

  it('adds --no-update for a project with no lock, so only the manifest changes', () => {
    assert.deepEqual(buildInvocation('/opt/composer', require_({ noUpdate: true })).args, [
      'require',
      ...QUIET,
      '--no-update',
      'psr/log:^3.0.2',
    ]);
    assert.deepEqual(
      buildInvocation('/opt/composer', {
        kind: 'development',
        name: 'psr/log',
        noUpdate: true,
        type: 'remove',
      }).args,
      ['remove', '--dev', ...QUIET, '--no-update', 'psr/log'],
    );
  });

  it('removes from the section that declares the package', () => {
    assert.deepEqual(
      buildInvocation('/opt/composer', {
        kind: 'runtime',
        name: 'psr/log',
        noUpdate: false,
        type: 'remove',
      }).args,
      ['remove', ...QUIET, 'psr/log'],
    );
  });

  it('updates every named package in one command, without a section or a version', () => {
    assert.deepEqual(
      buildInvocation('/opt/composer', {
        names: ['psr/log', 'monolog/monolog'],
        type: 'update',
      }).args,
      ['update', ...QUIET, 'psr/log', 'monolog/monolog'],
    );
  });

  it('never adds a flag that would override what Composer says', () => {
    const changes: ComposerChange[] = [
      require_(),
      require_({ kind: 'development', noUpdate: true }),
      { kind: 'runtime', name: 'a/b', noUpdate: false, type: 'remove' },
      { names: ['a/b', 'c/d'], type: 'update' },
    ];

    for (const change of changes) {
      const args = buildInvocation('/opt/composer', change).args;

      for (const flag of FORBIDDEN) {
        assert.equal(args.includes(flag), false, `${change.type} ${flag}`);
      }
    }
  });

  it('adds --update-with-dependencies only when asked, and never the all-dependencies flag', () => {
    assert.deepEqual(buildInvocation('/opt/composer', require_({ withDependencies: true })).args, [
      'require',
      ...QUIET,
      '--update-with-dependencies',
      'psr/log:^3.0.2',
    ]);
    assert.deepEqual(
      buildInvocation('/opt/composer', { names: ['a/b'], type: 'update', withDependencies: true })
        .args,
      ['update', ...QUIET, '--update-with-dependencies', 'a/b'],
    );

    for (const change of [
      require_({ withDependencies: true }),
      { names: ['a/b', 'c/d'], type: 'update', withDependencies: true } as const,
    ]) {
      const args = buildInvocation('/opt/composer', change).args;

      for (const flag of ['--with-all-dependencies', '-W', '-w', '--with-dependencies']) {
        assert.equal(args.includes(flag), false, flag);
      }
    }

    assert.equal(
      buildInvocation('/opt/composer', require_({ withDependencies: false })).args.includes(
        '--update-with-dependencies',
      ),
      false,
    );
  });

  it('refuses to move dependencies in a change that only edits the manifest', () => {
    assert.throws(
      () => buildInvocation('/opt/composer', require_({ noUpdate: true, withDependencies: true })),
      /nothing to move/u,
    );
  });

  it('writes a constraint as given when it is one the manager accepts', () => {
    for (const constraint of ['^1.6', '~1.6.0', '1.6.3', '1.6.*', '*']) {
      assert.deepEqual(
        buildInvocation('/opt/composer', constrained(constraint)).args,
        ['require', ...QUIET, `psr/log:${constraint}`],
        constraint,
      );
    }

    assert.deepEqual(
      buildInvocation('/opt/composer', constrained('^1.6', { kind: 'development', noUpdate: true }))
        .args,
      ['require', '--dev', ...QUIET, '--no-update', 'psr/log:^1.6'],
    );
  });

  it('names every requirement of a batch in one command, in the one section', () => {
    const batch = (overrides: Partial<Extract<ComposerChange, { requirements: unknown }>> = {}) =>
      ({
        kind: 'runtime',
        noUpdate: false,
        requirements: [
          { constraint: '^1.6', name: 'psr/log' },
          { constraint: '~2.4.0', name: 'monolog/monolog' },
        ],
        type: 'require',
        ...overrides,
      }) satisfies ComposerChange;

    assert.deepEqual(buildInvocation('/opt/composer', batch()).args, [
      'require',
      ...QUIET,
      'psr/log:^1.6',
      'monolog/monolog:~2.4.0',
    ]);
    assert.deepEqual(
      buildInvocation('/opt/composer', batch({ kind: 'development', noUpdate: true })).args,
      ['require', '--dev', ...QUIET, '--no-update', 'psr/log:^1.6', 'monolog/monolog:~2.4.0'],
    );
  });

  it('checks every requirement of a batch again, and refuses an empty one', () => {
    const batch = (requirements: { constraint: string; name: string }[]): ComposerChange => ({
      kind: 'runtime',
      noUpdate: false,
      requirements,
      type: 'require',
    });

    assert.throws(() => buildInvocation('/opt/composer', batch([])), /at least one package/u);
    assert.throws(
      () =>
        buildInvocation(
          '/opt/composer',
          batch([
            { constraint: '^1.6', name: 'psr/log' },
            { constraint: '^1.0 || ^2.0', name: 'a/b' },
          ]),
        ),
      /not a valid constraint/u,
    );
    assert.throws(
      () =>
        buildInvocation(
          '/opt/composer',
          batch([
            { constraint: '^1.6', name: 'psr/log' },
            { constraint: '^1.6', name: '--no-plugins' },
          ]),
        ),
      /not a valid package name/u,
    );
  });

  it('validates a constraint again where the command is built, whatever checked it before', () => {
    for (const constraint of [
      '',
      '>=1.6',
      '^1.0 || ^2.0',
      '<2',
      '^1.6 ',
      '^1.6"',
      '^1.6&calc',
      '%PATH%',
      '!x',
      '--no-plugins',
      '-W',
      '^1.6\n--ignore-platform-reqs',
      'dev-main',
    ]) {
      assert.throws(
        () => buildInvocation('/opt/composer', constrained(constraint)),
        /not a valid constraint/u,
        JSON.stringify(constraint),
      );
    }
  });

  it('validates names and versions again where the command is built', () => {
    for (const name of [
      '--no-plugins',
      '-W',
      'Psr/Log',
      'a b/c',
      'psr/log && calc',
      '$(calc)/x',
      'psr/log"',
      '',
    ]) {
      assert.throws(
        () => buildInvocation('/opt/composer', require_({ name })),
        /not a valid package name/u,
        JSON.stringify(name),
      );
      assert.throws(
        () =>
          buildInvocation('/opt/composer', {
            kind: 'runtime',
            name,
            noUpdate: false,
            type: 'remove',
          }),
        /not a valid package name/u,
      );
      assert.throws(
        () => buildInvocation('/opt/composer', { names: ['psr/log', name], type: 'update' }),
        /not a valid package name/u,
      );
    }

    for (const version of [
      '',
      '^3.0',
      '~3',
      'dev-main',
      '3.x-dev',
      '1.0 --ignore-platform-reqs',
      '1;calc',
      '"1"',
      '%1',
      '1.0.0 ',
    ]) {
      assert.throws(
        () => buildInvocation('/opt/composer', require_({ version })),
        /not a valid version/u,
        JSON.stringify(version),
      );
    }
  });

  it('refuses an update that names nothing, which Composer would take to mean everything', () => {
    assert.throws(
      () => buildInvocation('/opt/composer', { names: [], type: 'update' }),
      /at least one package/u,
    );
  });
});

describe('buildInvocation for a repository', () => {
  const CONFIG_QUIET = ['--no-interaction', '--no-ansi'];
  const add = (id: string, address: string): ComposerChange => ({
    address,
    id,
    type: 'addRepository',
  });
  const remove = (id: string): ComposerChange => ({ id, type: 'removeRepository' });
  const PLANTED = 'PLANTED-repo-S3CR3T-71ac';

  it('adds a composer repository by id and address, and nothing else', () => {
    assert.deepEqual(
      buildInvocation('/opt/composer', add('acme-private', 'https://repo.acme.test/')),
      {
        args: [
          'config',
          ...CONFIG_QUIET,
          'repositories.acme-private',
          'composer',
          'https://repo.acme.test/',
        ],
        command: '/opt/composer',
      },
    );
  });

  it('removes a repository by its place, when asked to, and only by digits', () => {
    assert.deepEqual(
      buildInvocation('/opt/composer', { id: 'acme', position: '12', type: 'removeRepository' }),
      {
        args: ['config', ...CONFIG_QUIET, '--unset', 'repositories.12'],
        command: '/opt/composer',
      },
    );

    for (const position of [
      '',
      'acme',
      '1.2',
      '-1',
      '1e3',
      '1 ',
      '0x1',
      '１２',
      '1234567',
      '0;ls',
    ]) {
      assert.throws(
        () => buildInvocation('/opt/composer', { id: 'acme', position, type: 'removeRepository' }),
        /place given for the repository/u,
        JSON.stringify(position),
      );
    }
  });

  it('removes a repository by its id', () => {
    assert.deepEqual(buildInvocation('/opt/composer', remove('acme.private_2')), {
      args: ['config', ...CONFIG_QUIET, '--unset', 'repositories.acme.private_2'],
      command: '/opt/composer',
    });
  });

  it('does not pass a flag composer config does not have, such as --no-progress', () => {
    for (const change of [add('a', 'https://a.test/'), remove('a')]) {
      assert.equal(buildInvocation('/opt/composer', change).args.includes('--no-progress'), false);
    }
  });

  it('never adds a flag that would override what Composer says', () => {
    for (const change of [add('a', 'https://a.test/'), remove('a')]) {
      const args = buildInvocation('/opt/composer', change).args;

      for (const flag of [...FORBIDDEN, '--global', '--file', '--append']) {
        assert.equal(args.includes(flag), false, `${change.type} ${flag}`);
      }
    }
  });

  it('stores the address in the form the URL parser gives, so a stray space or line break never reaches Composer', () => {
    assert.equal(
      buildInvocation('/opt/composer', add('a', ' https://Repo.Acme.test/p\t/a ')).args.at(-1),
      'https://repo.acme.test/p/a',
    );
  });

  it('accepts http to this machine, which usableAddress allows', () => {
    for (const address of ['http://127.0.0.1:8080/', 'http://localhost/', 'http://[::1]:9/x']) {
      assert.equal(
        buildInvocation('/opt/composer', add('local', address)).args.at(-1),
        new URL(address).href,
      );
    }
  });

  it('validates an id again where the command is built, for a removal as well', () => {
    for (const id of [
      '',
      '--unset',
      '-x',
      '.x',
      'a b',
      'a;calc',
      'a&b',
      'a"b',
      'a%b',
      'a^b',
      '$(calc)',
      '../x',
      'a/b',
      'a\nb',
      'a\u0000',
      'é',
      '0',
      '12',
      'a'.repeat(65),
    ]) {
      assert.throws(
        () => buildInvocation('/opt/composer', add(id, 'https://a.test/')),
        /not a valid repository id/u,
        JSON.stringify(id),
      );
      assert.throws(
        () => buildInvocation('/opt/composer', remove(id)),
        /not a valid repository id/u,
        JSON.stringify(id),
      );
    }

    assert.equal(
      buildInvocation('/opt/composer', add('1st.party-repo_2', 'https://a.test/')).args[3],
      'repositories.1st.party-repo_2',
    );
  });

  it('will not add a repository under the id of Packagist, but will remove one that is declared so', () => {
    for (const id of ['packagist', 'packagist.org', 'Packagist.ORG']) {
      assert.throws(
        () => buildInvocation('/opt/composer', add(id, 'https://a.test/')),
        /names Packagist/u,
        id,
      );
      assert.deepEqual(buildInvocation('/opt/composer', remove(id)).args.slice(-2), [
        '--unset',
        `repositories.${id}`,
      ]);
    }
  });

  it('validates the address again where the command is built, and never says what it was', () => {
    for (const address of [
      '',
      'not a url',
      '-https://a.test/',
      '--global',
      'http://repo.acme.test/',
      'ftp://a.test/',
      'git://a.test/x.git',
      'javascript:alert(1)',
      'file:///etc/passwd',
      `https://deploy:${PLANTED}@repo.acme.test/`,
      `https://${PLANTED}@repo.acme.test/`,
      `http://deploy:${PLANTED}@localhost:8080/`,
      `https://repo.acme.test/?a=1&token=${PLANTED}`,
      `https://repo.acme.test/${PLANTED}%20x`,
      `https://repo.acme.test/${PLANTED}"`,
      `https://repo.acme.test/${PLANTED}|x`,
      `https://repo.acme.test/${PLANTED}!`,
      `https://repo.acme.test/${PLANTED}<x>`,
      `https://repo.acme.test/${PLANTED}`.padEnd(2100, 'a'),
    ]) {
      assert.throws(
        () => buildInvocation('/opt/composer', add('acme', address)),
        (error: unknown) =>
          error instanceof Error &&
          /^The address was not used: /u.test(error.message) &&
          !error.message.includes(PLANTED) &&
          !error.message.includes('repo.acme.test'),
        address.slice(0, 40),
      );
    }
  });
});

describe('what Composer receives', () => {
  let stub: StubComposer;
  let project: string;

  beforeEach(() => {
    stub = new StubComposer();
    project = mkdtempSync(path.join(tmpdir(), 'top marks project '));
  });

  afterEach(() => {
    stub.dispose();
    rmSync(project, { force: true, recursive: true });
  });

  it('is the exact command, caret included, whatever the platform quotes it through', async () => {
    const run = createComposerRunner({ workspaceFolders: () => [project] });
    const changes: [ComposerChange, string[]][] = [
      [require_({ version: 'v3.0.2' }), ['require', ...QUIET, 'psr/log:^3.0.2']],
      [
        require_({ kind: 'development', noUpdate: true, version: '1.0.0-RC1' }),
        ['require', '--dev', ...QUIET, '--no-update', 'psr/log:^1.0.0-RC1'],
      ],
      [constrained('~1.6.0'), ['require', ...QUIET, 'psr/log:~1.6.0']],
      [constrained('1.6.*'), ['require', ...QUIET, 'psr/log:1.6.*']],
      [
        { kind: 'runtime', name: 'psr/log', noUpdate: false, type: 'remove' },
        ['remove', ...QUIET, 'psr/log'],
      ],
      [
        { names: ['psr/log', 'monolog/monolog'], type: 'update' },
        ['update', ...QUIET, 'psr/log', 'monolog/monolog'],
      ],
      [
        {
          address: 'https://repo.acme.test:8443/a/b?x=1#top',
          id: 'acme.private-1',
          type: 'addRepository',
        },
        [
          'config',
          '--no-interaction',
          '--no-ansi',
          'repositories.acme.private-1',
          'composer',
          'https://repo.acme.test:8443/a/b?x=1#top',
        ],
      ],
      [
        { id: 'acme.private-1', type: 'removeRepository' },
        ['config', '--no-interaction', '--no-ansi', '--unset', 'repositories.acme.private-1'],
      ],
    ];

    for (const [change] of changes) {
      const result = await run(buildInvocation(stub.executable, change), project);

      assert.equal(result.code, 0);
    }

    assert.deepEqual(
      stub.calls().map((call) => call.args),
      changes.map(([, args]) => args),
    );
    assert.ok(stub.calls().every((call) => call.cwd.toLowerCase() === project.toLowerCase()));
  });
});
