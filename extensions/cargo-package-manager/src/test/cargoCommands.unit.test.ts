import assert from 'node:assert/strict';

import { buildInvocation } from '../extension/cargoCommands';
import type { CargoChange } from '../extension/cargoCommands';

const CARGO = '/usr/bin/cargo';

describe('buildInvocation', () => {
  it('adds a crate at a concrete version in the section it belongs to, after `--`', () => {
    assert.deepEqual(
      buildInvocation(CARGO, { kind: 'runtime', name: 'serde', type: 'add', version: '1.0.200' }),
      { args: ['add', '--', 'serde@1.0.200'], command: CARGO },
    );
    assert.deepEqual(
      buildInvocation(CARGO, { kind: 'development', name: 'rand', type: 'add', version: '0.8.5' })
        .args,
      ['add', '--dev', '--', 'rand@0.8.5'],
    );
    assert.deepEqual(
      buildInvocation(CARGO, {
        kind: 'build',
        name: 'cc',
        type: 'add',
        version: '1.0.0-rc.1',
      }).args,
      ['add', '--build', '--', 'cc@1.0.0-rc.1'],
    );
  });

  it('removes a dependency by its key, always naming the section', () => {
    assert.deepEqual(
      buildInvocation(CARGO, { key: 'logger', kind: 'runtime', type: 'remove' }).args,
      ['remove', '--', 'logger'],
    );
    assert.deepEqual(
      buildInvocation(CARGO, { key: 'tempfile', kind: 'development', type: 'remove' }).args,
      ['remove', '--dev', '--', 'tempfile'],
    );
    assert.deepEqual(buildInvocation(CARGO, { key: 'cc', kind: 'build', type: 'remove' }).args, [
      'remove',
      '--build',
      '--',
      'cc',
    ]);
  });

  it('moves the lock of one package, from the version it has to the one chosen', () => {
    assert.deepEqual(
      buildInvocation(CARGO, { from: '1.0.95', name: 'serde', to: '1.0.200', type: 'lock' }).args,
      ['update', '--package', 'serde@1.0.95', '--precise', '1.0.200'],
    );
  });

  it('writes a requirement as it is, in the section it is declared in', () => {
    assert.deepEqual(
      buildInvocation(CARGO, {
        kind: 'runtime',
        name: 'rand',
        requirement: '^0.9',
        type: 'require',
      }).args,
      ['add', '--', 'rand@^0.9'],
    );
    assert.deepEqual(
      buildInvocation(CARGO, {
        kind: 'development',
        name: 'rand',
        requirement: '=0.8.1',
        type: 'require',
      }).args,
      ['add', '--dev', '--', 'rand@=0.8.1'],
    );
  });

  it('refuses a requirement that is more than one plain requirement, or could be an option', () => {
    for (const requirement of [
      '>=1',
      '1, <2',
      '*',
      '1.*',
      '--git=x',
      '-1',
      '1 2',
      '',
      '^',
      '1\n',
    ]) {
      assert.throws(
        () =>
          buildInvocation(CARGO, { kind: 'runtime', name: 'rand', requirement, type: 'require' }),
        /not a valid requirement/u,
        JSON.stringify(requirement),
      );
    }
  });

  it('generates a lock file, naming nothing but the command', () => {
    assert.deepEqual(buildInvocation(CARGO, { type: 'lockfile' }), {
      args: ['generate-lockfile'],
      command: CARGO,
    });
  });

  it('refuses a name, key or version that is not what it should be, whatever validated it before', () => {
    const hostile = [
      '--git=https://evil.example/x',
      '-p',
      '--manifest-path=/etc/x',
      'a b',
      'a;b',
      'a\nb',
      '$(id)',
      '../x',
      'serde@1',
      '',
      'x'.repeat(65),
      '1serde',
    ];

    for (const value of hostile) {
      const changes: CargoChange[] = [
        { kind: 'runtime', name: value, type: 'add', version: '1.0.0' },
        { key: value, kind: 'runtime', type: 'remove' },
        { from: '1.0.0', name: value, to: '1.0.1', type: 'lock' },
      ];

      for (const change of changes) {
        assert.throws(() => buildInvocation(CARGO, change), /not a valid crate name/u, value);
      }
    }

    const versions = ['--yes', '^1.0', '1', '1.0', '>=1.0.0', '1.0.0 --git x', '1.0.0\n', '*', ''];

    for (const value of versions) {
      assert.throws(
        () =>
          buildInvocation(CARGO, { kind: 'runtime', name: 'serde', type: 'add', version: value }),
        /not a valid version/u,
        value,
      );
      assert.throws(
        () => buildInvocation(CARGO, { from: '1.0.0', name: 'serde', to: value, type: 'lock' }),
        /not a valid version/u,
        value,
      );
      assert.throws(
        () => buildInvocation(CARGO, { from: value, name: 'serde', to: '1.0.1', type: 'lock' }),
        /not a valid version/u,
        value,
      );
    }
  });

  it('refuses a section the webview invented', () => {
    assert.throws(
      () =>
        buildInvocation(CARGO, {
          kind: 'workspace',
          name: 'serde',
          type: 'add',
          version: '1.0.0',
        } as unknown as CargoChange),
      /section/u,
    );
  });

  it('brings the lock up to date after a workspace entry changed, naming nothing from the manifest', () => {
    assert.deepEqual(
      buildInvocation('/bin/cargo', {
        key: 'serde',
        name: 'serde',
        requirement: '1.2',
        type: 'workspace',
      }),
      { args: ['update', '--workspace'], command: '/bin/cargo' },
    );

    for (const change of [
      { key: 'serde', name: '--git=x', requirement: '1', type: 'workspace' },
      { key: 'serde', name: 'serde', requirement: '>=1, <2', type: 'workspace' },
      { key: 'serde', name: 'serde', requirement: '-1', type: 'workspace' },
      { key: 'a"b', name: 'serde', requirement: '1', type: 'workspace' },
    ] as const) {
      assert.throws(() => buildInvocation('/bin/cargo', change));
    }
  });

  it('names a target table and a renamed key in the one form Cargo reads as a value', () => {
    assert.deepEqual(
      buildInvocation('/bin/cargo', {
        kind: 'development',
        name: 'rand',
        rename: 'r2',
        target: 'cfg(target_os = "linux")',
        type: 'add',
        version: '0.8.5',
      }).args,
      ['add', '--dev', '--target=cfg(target_os = "linux")', '--rename=r2', '--', 'rand@0.8.5'],
    );
    assert.deepEqual(
      buildInvocation('/bin/cargo', {
        key: 'r2',
        kind: 'runtime',
        target: 'x86_64-pc-windows-msvc',
        type: 'remove',
      }).args,
      ['remove', '--target=x86_64-pc-windows-msvc', '--', 'r2'],
    );

    for (const change of [
      {
        kind: 'runtime',
        name: 'rand',
        target: 'cfg(unix)\n--git=x',
        type: 'add',
        version: '1.0.0',
      },
      { kind: 'runtime', name: 'rand', rename: '--git=x', type: 'add', version: '1.0.0' },
      { kind: 'runtime', name: 'rand', rename: 'a b', requirement: '1', type: 'require' },
      { key: 'rand', kind: 'runtime', target: "cfg(unix'", type: 'remove' },
    ] as const) {
      assert.throws(() => buildInvocation('/bin/cargo', change), JSON.stringify(change));
    }
  });
});
