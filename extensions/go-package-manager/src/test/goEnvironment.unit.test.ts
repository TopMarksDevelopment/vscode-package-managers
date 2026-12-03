import assert from 'node:assert/strict';

import { parseEnvFile, readGoEnvironment, userEnvFile } from '../extension/goEnvironment';

describe('parseEnvFile (cmd/go/internal/cfg readEnvFile)', () => {
  it('reads KEY=VALUE lines, and nothing that does not start with A to Z or hold an =', () => {
    const values = parseEnvFile(
      [
        '# a comment',
        'GOPROXY=https://proxy.example.com,direct',
        'GOPRIVATE=*.corp.example.com,rsc.io/private',
        'lower=case',
        '=novalue',
        'NOEQUALS',
        '',
        'GOFLAGS=-mod=mod',
        'GOSUMDB=sum.example.com\r',
      ].join('\n'),
    );

    assert.deepEqual(
      [...values],
      [
        ['GOPROXY', 'https://proxy.example.com,direct'],
        ['GOPRIVATE', '*.corp.example.com,rsc.io/private'],
        ['GOFLAGS', '-mod=mod'],
        ['GOSUMDB', 'sum.example.com'],
      ],
    );
  });

  it('keeps the last of a key written twice, and an = inside a value', () => {
    const values = parseEnvFile('GOFLAGS=-a\nGOFLAGS=-b=c\n');

    assert.equal(values.get('GOFLAGS'), '-b=c');
  });

  it('reads a very large or odd file without trouble', () => {
    const started = Date.now();

    parseEnvFile('A=\n'.repeat(1_000_000));
    parseEnvFile('='.repeat(5_000_000));
    parseEnvFile('\n'.repeat(5_000_000));
    assert.ok(Date.now() - started < 3000);
    assert.equal(parseEnvFile('__proto__=1\nA__proto__=2\n').get('A__proto__'), '2');
  });
});

describe('userEnvFile', () => {
  it('is GOENV, unless it is off, else the user-config folder by platform', () => {
    assert.equal(userEnvFile({ GOENV: '/custom/env' }, 'linux', '/home/u'), '/custom/env');
    assert.equal(userEnvFile({ GOENV: 'off' }, 'linux', '/home/u'), undefined);
    assert.equal(userEnvFile({}, 'linux', '/home/u'), '/home/u/.config/go/env');
    assert.equal(userEnvFile({ XDG_CONFIG_HOME: '/xdg' }, 'linux', '/home/u'), '/xdg/go/env');
    assert.equal(
      userEnvFile({}, 'darwin', '/Users/u'),
      '/Users/u/Library/Application Support/go/env',
    );
    assert.equal(
      userEnvFile({ AppData: 'C:\\Users\\u\\AppData\\Roaming' }, 'win32', 'C:\\Users\\u'),
      'C:\\Users\\u\\AppData\\Roaming\\go\\env',
    );
    assert.equal(userEnvFile({}, 'linux', ''), undefined);
  });

  it('does not take a relative folder, which would be resolved against the workspace', () => {
    assert.equal(userEnvFile({ GOENV: 'go/env' }, 'linux', '/home/u'), undefined);
    assert.equal(
      userEnvFile({ XDG_CONFIG_HOME: 'conf' }, 'linux', '/home/u'),
      '/home/u/.config/go/env',
    );
  });
});

describe('readGoEnvironment', () => {
  const read = (env: Record<string, string>, file?: string) =>
    readGoEnvironment({
      env,
      platform: 'linux',
      readFile: () => Promise.resolve(file),
      home: '/home/u',
    });

  it('uses Go’s own defaults when nothing is set (go.env, seen)', async () => {
    const environment = await read({});

    assert.equal(environment.get('GOPROXY'), 'https://proxy.golang.org,direct');
    assert.equal(environment.get('GOPRIVATE'), '');
    assert.equal(environment.get('GOAUTH'), 'netrc');
  });

  it('prefers the environment, then the user’s file, as Go does (seen)', async () => {
    const file = 'GOPROXY=http://file.example\nGOPRIVATE=from.file\n';
    const environment = await read({ GOPROXY: 'https://env.example' }, file);

    assert.equal(environment.get('GOPROXY'), 'https://env.example');
    assert.equal(environment.get('GOPRIVATE'), 'from.file');
  });

  it('treats an empty variable as not set, as Go does', async () => {
    const environment = await read({ GOPROXY: '' }, 'GOPROXY=https://file.example\n');

    assert.equal(environment.get('GOPROXY'), 'https://file.example');
  });

  it('says where a value came from, without ever holding it in a printed form', async () => {
    const environment = await read({ GOPRIVATE: 'a.test' }, 'GONOPROXY=b.test\n');

    assert.equal(environment.origin('GOPRIVATE'), 'the environment');
    assert.equal(environment.origin('GONOPROXY'), 'your own Go configuration');
    assert.equal(environment.origin('GOPROXY'), 'Go’s defaults');
    assert.ok(!JSON.stringify(environment).includes('a.test'));
  });

  it('reads nothing from the user’s file when GOENV is off', async () => {
    const environment = await read({ GOENV: 'off' }, 'GOPROXY=https://file.example\n');

    assert.equal(environment.get('GOPROXY'), 'https://proxy.golang.org,direct');
  });
});
