import assert from 'node:assert/strict';

import type { CommandResult } from '../../../../src/family/extension/commandRunner';
import { interpretProbe, parseToolVersion, ToolLocator, TOOLS } from '../extension/toolExecutable';

const ok = (output: string): CommandResult => ({ code: 0, output });

describe('parseToolVersion', () => {
  it('reads what each tool was seen to print', () => {
    assert.deepEqual(parseToolVersion('uv', 'uv 0.11.32 (x86_64-unknown-linux-gnu)\n'), {
      major: 0,
      minor: 11,
      text: '0.11.32',
    });
    assert.deepEqual(parseToolVersion('poetry', 'Poetry (version 2.4.3)\n'), {
      major: 2,
      minor: 4,
      text: '2.4.3',
    });
    assert.equal(parseToolVersion('uv', 'uv 0.5.0')?.minor, 5);
  });

  it('finds the line among what is printed around it, and reads nothing else', () => {
    assert.equal(
      parseToolVersion('poetry', 'Skipping virtualenv creation\nPoetry (version 2.0.1)\n')?.text,
      '2.0.1',
    );
    assert.equal(parseToolVersion('uv', 'Poetry (version 2.4.3)'), undefined);
    assert.equal(parseToolVersion('poetry', 'uv 0.11.32'), undefined);
    assert.equal(parseToolVersion('uv', ''), undefined);
    assert.equal(parseToolVersion('uv', 'not uv 1.2.3'), undefined);
  });
});

describe('interpretProbe', () => {
  it('accepts a version that has the options the view runs it with, and says what is too old', () => {
    assert.deepEqual(interpretProbe('uv', '/bin/uv', ok('uv 0.11.32 (linux)')), {
      available: true,
      executable: '/bin/uv',
      version: '0.11.32',
    });

    const oldUv = interpretProbe('uv', '/bin/uv', ok('uv 0.4.30'));
    const oldPoetry = interpretProbe('poetry', '/bin/poetry', ok('Poetry (version 1.8.5)'));

    assert.match(oldUv.available ? '' : oldUv.reason, /uv 0\.4\.30 is not supported.*uv 0\.5/u);
    assert.match(
      oldPoetry.available ? '' : oldPoetry.reason,
      /Poetry 1\.8\.5 is not supported.*Poetry 2\.0/u,
    );
    assert.equal(interpretProbe('poetry', '/p', ok('Poetry (version 2.0.0)')).available, true);
  });

  it('says why a program that is missing, fails or answers nonsense cannot be used', () => {
    const missing = interpretProbe('uv', '/nope/uv', { code: 1, output: 'spawn /nope/uv ENOENT' });
    const failed = interpretProbe('poetry', '/bin/poetry', { code: 2, output: '\nboom\nmore' });
    const odd = interpretProbe('uv', '/bin/uv', ok('hello'));

    assert.match(missing.available ? '' : missing.reason, /uv was not found at \/nope\/uv/u);
    assert.match(failed.available ? '' : failed.reason, /Poetry could not be run: boom$/u);
    assert.match(odd.available ? '' : odd.reason, /version could not be read/u);
  });

  it('does not repeat an address with a password, or a long line, from what a program printed', () => {
    const status = interpretProbe('uv', '/bin/uv', {
      code: 2,
      output: `error: https://user:hunter2@index.example/simple ${'x'.repeat(500)}`,
    });
    const reason = status.available ? '' : status.reason;

    assert.doesNotMatch(reason, /hunter2|user:/u);
    assert.ok(reason.length < 300);
  });
});

describe('ToolLocator', () => {
  const locator = (
    options: {
      configured?: Partial<Record<'poetry' | 'uv', string>>;
      files?: readonly string[];
      platform?: NodeJS.Platform;
      probed?: string[];
    } = {},
  ): ToolLocator =>
    new ToolLocator({
      workspaceFolders: () => [],
      configuredPath: (tool) => options.configured?.[tool],
      environment: () => ({ PATH: '/usr/bin:/home/me/.local/bin', PATHEXT: '.CMD;.EXE' }),
      isFile: (location) =>
        (options.files ?? ['/home/me/.local/bin/uv', '/usr/bin/poetry']).includes(location),
      platform: options.platform ?? 'linux',
      probe: (executable) => {
        options.probed?.push(executable);
        return Promise.resolve(
          ok(executable.includes('poetry') ? 'Poetry (version 2.4.3)' : 'uv 0.11.32'),
        );
      },
    });

  it('finds each tool on the PATH by its full path, and asks each once', async () => {
    const probed: string[] = [];
    const tools = locator({ probed });

    assert.deepEqual(await tools.status('uv'), {
      available: true,
      executable: '/home/me/.local/bin/uv',
      version: '0.11.32',
    });
    assert.equal((await tools.status('poetry')).available, true);
    await tools.status('uv');
    assert.deepEqual(probed, ['/home/me/.local/bin/uv', '/usr/bin/poetry']);
    tools.clear();
    await tools.status('uv');
    assert.equal(probed.length, 3);
  });

  it('says a tool that is not installed was not found, without running anything', async () => {
    const probed: string[] = [];
    const status = await locator({ files: [], probed }).status('poetry');

    assert.equal(status.available, false);
    assert.match(status.available ? '' : status.reason, /^Poetry was not found/u);
    assert.deepEqual(probed, []);
  });

  it('uses the path the user set, and only an absolute one', async () => {
    const probed: string[] = [];
    const set = locator({
      configured: { uv: '/opt/uv/uv' },
      files: ['/opt/uv/uv'],
      probed,
    });
    const relative = await locator({ configured: { uv: './uv' }, files: ['./uv'] }).status('uv');

    assert.equal((await set.status('uv')).available, true);
    assert.deepEqual(probed, ['/opt/uv/uv']);
    assert.equal(relative.available, false);
    assert.match(relative.available ? '' : relative.reason, new RegExp(TOOLS.uv.setting, 'u'));
  });

  it('never starts a batch file on Windows, which would need cmd.exe', async () => {
    const probed: string[] = [];
    const shim = await locator({
      files: ['/usr/bin\\poetry.cmd', '/usr/bin\\poetry.CMD'],
      platform: 'win32',
      probed,
    }).status('poetry');
    const named = await locator({
      configured: { poetry: 'C:\\tools\\poetry.cmd' },
      files: ['C:\\tools\\poetry.cmd'],
      platform: 'win32',
      probed,
    }).status('poetry');

    assert.equal(shim.available, false);
    assert.equal(named.available, false);
    assert.match(named.available ? '' : named.reason, /batch file/u);
    assert.deepEqual(probed, []);
  });
});
