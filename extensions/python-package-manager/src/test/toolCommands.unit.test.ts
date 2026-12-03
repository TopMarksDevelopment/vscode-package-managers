import assert from 'node:assert/strict';

import type { ToolChange } from '../extension/toolCommands';
import { buildInvocation, uvBoundary } from '../extension/toolCommands';
import type { DependencySection, Tool } from '../shared/model';

const RUNTIME: DependencySection = { kind: 'runtime' };
const args = (tool: Tool, change: ToolChange): readonly string[] =>
  buildInvocation(tool, `/bin/${tool}`, change).args;
const UV_BOUNDARY = uvBoundary();

describe('the commands uv is run with', () => {
  // The runner gives a uv command of a project's `--python` and its own project environment.
  it('says which tool each command is for, so the runner knows a project’s uv command', () => {
    for (const tool of ['uv', 'poetry'] as const) {
      assert.equal(buildInvocation(tool, `/bin/${tool}`, { type: 'lockfile' }).tool, tool);
    }
  });

  it('never syncs an environment, builds, downloads a Python or starts a keyring program', () => {
    const changes: ToolChange[] = [
      { name: 'alpha', section: RUNTIME, type: 'add', version: '1.2.0' },
      { name: 'alpha', section: { kind: 'group', name: 'dev' }, type: 'remove' },
      { name: 'alpha', type: 'lock', version: '1.2.0' },
      { type: 'lockfile' },
    ];

    for (const change of changes) {
      const built = args('uv', change);

      for (const flag of ['--no-build', '--no-python-downloads']) {
        assert.ok(built.includes(flag), `${change.type} has ${flag}`);
      }

      assert.equal(built[built.indexOf('--keyring-provider') + 1], 'disabled');

      if (change.type === 'add' || change.type === 'remove') {
        assert.ok(built.includes('--no-sync'), `${change.type} never creates an environment`);
      }
    }

    assert.deepEqual(
      [...UV_BOUNDARY],
      ['--no-build', '--no-python-downloads', '--keyring-provider', 'disabled'],
    );
  });

  it('always says which keyring provider, and it is the user’s own or none', () => {
    const changes: ToolChange[] = [
      { name: 'alpha', section: RUNTIME, type: 'add', version: '1.2.0' },
      { name: 'alpha', section: RUNTIME, type: 'remove' },
      { name: 'alpha', type: 'lock', version: '1.2.0' },
      { type: 'lockfile' },
    ];
    const provider = (built: readonly string[]): unknown => [
      built.filter((argument) => argument === '--keyring-provider').length,
      built[built.indexOf('--keyring-provider') + 1],
    ];

    for (const change of changes) {
      // Passed every time, so a project's own `keyring-provider` is never the one in force.
      assert.deepEqual(provider(buildInvocation('uv', '/bin/uv', change).args), [1, 'disabled']);
      assert.deepEqual(
        provider(buildInvocation('uv', '/bin/uv', change, { poetry: true, uv: 'disabled' }).args),
        [1, 'disabled'],
      );
      assert.deepEqual(
        provider(
          buildInvocation('uv', '/bin/uv', change, { poetry: false, uv: 'subprocess' }).args,
        ),
        [1, 'subprocess'],
      );
      // Anything else that reaches here is not a provider, and is off.
      assert.deepEqual(
        provider(
          buildInvocation('uv', '/bin/uv', change, {
            poetry: false,
            uv: '--config-file=/ws/uv.toml' as 'disabled',
          }).args,
        ),
        [1, 'disabled'],
      );
    }

    // Poetry's keyring is decided by its environment, never by an argument.
    assert.deepEqual(
      buildInvocation(
        'poetry',
        '/bin/poetry',
        { type: 'lockfile' },
        { poetry: true, uv: 'subprocess' },
      ).args,
      ['lock', '--no-interaction', '--no-plugins'],
    );
  });

  it('writes an exact pin, in the table asked for, after the end of the options', () => {
    assert.deepEqual(
      args('uv', { name: 'Alpha_Pkg', section: RUNTIME, type: 'add', version: '1.2.0' }),
      ['add', '--no-sync', ...UV_BOUNDARY, '--', 'Alpha_Pkg==1.2.0'],
    );
    assert.deepEqual(
      args('uv', {
        name: 'alpha',
        section: { kind: 'optional', name: 'speed' },
        type: 'add',
        version: '1!2.0rc1',
      }).slice(-4),
      ['--optional', 'speed', '--', 'alpha==1!2.0rc1'],
    );
    assert.deepEqual(
      args('uv', { name: 'alpha', section: { kind: 'group', name: 'dev' }, type: 'remove' }).slice(
        -4,
      ),
      ['--group', 'dev', '--', 'alpha'],
    );
  });

  it('moves one package in the lock to the version named, and creates a lock with nothing else', () => {
    assert.deepEqual(args('uv', { name: 'Alpha_Pkg', type: 'lock', version: '1.2.0' }), [
      'lock',
      ...UV_BOUNDARY,
      '--upgrade-package',
      'alpha-pkg==1.2.0',
    ]);
    assert.deepEqual(args('uv', { type: 'lockfile' }), ['lock', ...UV_BOUNDARY]);
  });
});

describe('the commands Poetry is run with', () => {
  it('only ever writes the lock, never an environment, never waits for an answer, and loads no plugin', () => {
    assert.deepEqual(
      args('poetry', { name: 'alpha', section: RUNTIME, type: 'add', version: '1.2.0' }),
      ['add', '--lock', '--no-interaction', '--no-plugins', '--', 'alpha==1.2.0'],
    );
    assert.deepEqual(
      args('poetry', { name: 'alpha', section: { kind: 'group', name: 'dev' }, type: 'remove' }),
      ['remove', '--lock', '--no-interaction', '--no-plugins', '--group', 'dev', '--', 'alpha'],
    );
    assert.deepEqual(args('poetry', { name: 'Alpha.Pkg', type: 'lock', version: '1.2.0' }), [
      'update',
      '--lock',
      '--no-interaction',
      '--no-plugins',
      '--',
      'alpha-pkg',
    ]);
    assert.deepEqual(args('poetry', { type: 'lockfile' }), [
      'lock',
      '--no-interaction',
      '--no-plugins',
    ]);
  });

  it('has no command that removes from an extra', () => {
    assert.throws(
      () =>
        args('poetry', { name: 'alpha', section: { kind: 'optional', name: 'x' }, type: 'remove' }),
      /no command that removes a dependency from an extra/u,
    );
  });
});

describe('what never becomes an argument', () => {
  const hostileNames = [
    '--index-url=https://evil.test/simple',
    '-e',
    '-r requirements.txt',
    '../../etc/passwd',
    './local',
    'alpha @ https://evil.test/a.whl',
    'alpha; python_version < "3"',
    'alpha[extra]',
    'alpha==1.0 --hash=sha256:0',
    'git+https://evil.test/a.git',
    'alpha\n--index-url=https://evil.test',
    '',
    ' alpha',
    'a'.repeat(300),
  ];
  const hostileVersions = [
    '1.0 --index-url https://evil.test',
    '1.0,<2',
    '1.0 ; os_name == "nt"',
    '1.0 @ file:///etc/passwd',
    '-1',
    '1.*',
    'V1.0',
    '1.0\n',
    '',
    `1.${'0'.repeat(200)}`,
  ];
  const hostileSections = ['--frozen', '-g', 'dev --index https://evil.test', '', 'dev\n', '../x'];

  for (const tool of ['uv', 'poetry'] as const) {
    it(`a name, a version or a section that is anything else, with ${tool}`, () => {
      for (const name of hostileNames) {
        assert.throws(() => args(tool, { name, section: RUNTIME, type: 'add', version: '1.0' }));
        assert.throws(() => args(tool, { name, section: RUNTIME, type: 'remove' }));
        assert.throws(() => args(tool, { name, type: 'lock', version: '1.0' }));
      }

      for (const version of hostileVersions) {
        assert.throws(() => args(tool, { name: 'alpha', section: RUNTIME, type: 'add', version }));
        assert.throws(() => args(tool, { name: 'alpha', type: 'lock', version }));
      }

      for (const name of hostileSections) {
        assert.throws(() =>
          args(tool, {
            name: 'alpha',
            section: { kind: 'group', name },
            type: 'add',
            version: '1.0',
          }),
        );
        assert.throws(() =>
          args(tool, { name: 'alpha', section: { kind: 'group', name }, type: 'remove' }),
        );
      }

      assert.throws(() =>
        args(tool, { name: 'alpha', section: { kind: 'group' }, type: 'add', version: '1.0' }),
      );
      assert.throws(() =>
        args(tool, {
          name: 'alpha',
          section: { kind: 'weird', name: 'dev' } as unknown as DependencySection,
          type: 'add',
          version: '1.0',
        }),
      );
    });

    it(`puts nothing that could be read as an option after the options end, with ${tool}`, () => {
      const built = args(tool, { name: 'a', section: RUNTIME, type: 'add', version: '1' });

      assert.deepEqual(built.slice(built.indexOf('--')), ['--', 'a==1']);
    });
  }

  it('a tool that is not one of the two', () => {
    assert.throws(() => buildInvocation('pip' as Tool, '/bin/pip', { type: 'lockfile' }));
  });

  it('an error that repeats a long name in full', () => {
    assert.throws(
      () => args('uv', { name: `x${'!'.repeat(500)}`, section: RUNTIME, type: 'remove' }),
      (error: Error) => error.message.length < 120,
    );
  });
});
