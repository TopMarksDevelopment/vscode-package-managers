import assert from 'node:assert/strict';

import { buildInvocation } from '../extension/goCommands';
import type { GoChange } from '../extension/goCommands';

const GO = '/usr/local/go/bin/go';

describe('buildInvocation', () => {
  it('gets a module at one version, after `--`', () => {
    assert.deepEqual(
      buildInvocation(GO, { path: 'github.com/a/b', type: 'get', version: 'v1.2.3' }),
      { args: ['get', '--', 'github.com/a/b@v1.2.3'], command: GO },
    );
    assert.deepEqual(
      buildInvocation(GO, {
        path: 'example.test/Cap',
        type: 'get',
        version: 'v0.0.0-20240102030405-abcdef123456',
      }).args,
      ['get', '--', 'example.test/Cap@v0.0.0-20240102030405-abcdef123456'],
    );
    assert.deepEqual(
      buildInvocation(GO, { path: 'example.test/a', type: 'get', version: 'v2.0.0+incompatible' })
        .args,
      ['get', '--', 'example.test/a@v2.0.0+incompatible'],
    );
  });

  it('drops one requirement by editing go.mod, which needs no network', () => {
    assert.deepEqual(buildInvocation(GO, { path: 'github.com/a/b', type: 'drop' }), {
      args: ['mod', 'edit', '-droprequire=github.com/a/b'],
      command: GO,
    });
  });

  it('writes go.sum by downloading, never by tidying', () => {
    assert.deepEqual(buildInvocation(GO, { type: 'sum' }), {
      args: ['mod', 'download', 'all'],
      command: GO,
    });
  });

  it('refuses a path or a version that is not what it should be, whatever validated it before', () => {
    const hostile = [
      '--exec=evil',
      '-u',
      'a b',
      'a;b',
      'a\nb',
      '$(id)',
      '../x',
      'example.test/a@v1.0.0',
      'example.test/a"',
      '',
      'x'.repeat(513),
    ];

    for (const value of hostile) {
      const changes: GoChange[] = [
        { path: value, type: 'get', version: 'v1.0.0' },
        { path: value, type: 'drop' },
      ];

      for (const change of changes) {
        assert.throws(() => buildInvocation(GO, change), /not a valid module path/u, value);
      }
    }

    const versions = [
      '--yes',
      '-u',
      '1.0.0',
      'v1',
      'v1.0',
      'latest',
      'none',
      'upgrade',
      'v1.0.0 -u',
      'v1.0.0\n',
      'v1.0.0@x',
      '',
      `v1.0.0-${'a'.repeat(200)}`,
    ];

    for (const value of versions) {
      assert.throws(
        () => buildInvocation(GO, { path: 'example.test/a', type: 'get', version: value }),
        /not a valid version/u,
        JSON.stringify(value),
      );
    }
  });

  it('does not echo a long value whole into its message', () => {
    assert.throws(
      () => buildInvocation(GO, { path: `-${'x'.repeat(5000)}`, type: 'drop' }),
      (error: unknown) => error instanceof Error && error.message.length < 200,
    );
  });
});
