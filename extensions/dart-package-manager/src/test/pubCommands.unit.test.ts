import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { itGivesNoPathEntryInTheWorkspace } from '../../../../src/family/test/support/pathEntries';
import { buildInvocation } from '../extension/pubCommands';
import {
  createPubRunner,
  dartVersionProbe,
  pubEnvironment,
  scrubPubOutput,
} from '../extension/pubRunner';

const DART = '/sdk/bin/dart';

describe('buildInvocation', () => {
  it('adds with a ^ constraint, in the section the package is declared in, after --', () => {
    assert.deepEqual(
      buildInvocation(DART, {
        name: 'alpha',
        section: 'dependencies',
        type: 'add',
        version: '2.0.0',
      }).args,
      ['pub', 'add', '--no-example', '--', 'alpha:^2.0.0'],
    );
    assert.deepEqual(
      buildInvocation(DART, {
        name: 'beta',
        section: 'dev_dependencies',
        type: 'add',
        version: '2.0.0-dev.1+3',
      }).args,
      ['pub', 'add', '--no-example', '--', 'dev:beta:^2.0.0-dev.1+3'],
    );
  });

  it('keeps a hosted declaration at its own repository with the full descriptor', () => {
    assert.deepEqual(
      buildInvocation(DART, {
        hostedUrl: 'http://127.0.0.1:8711/pub/',
        name: 'alpha',
        section: 'dependencies',
        type: 'add',
        version: '2.0.0',
      }).args.at(-1),
      "alpha:{hosted: http://127.0.0.1:8711/pub/, version: '^2.0.0'}",
    );
  });

  it('removes and upgrades one named package, never every package', () => {
    assert.deepEqual(buildInvocation(DART, { name: 'alpha', type: 'remove' }), {
      args: ['pub', 'remove', '--no-example', '--', 'alpha'],
      command: DART,
    });
    assert.deepEqual(buildInvocation(DART, { name: 'alpha', type: 'upgrade' }).args, [
      'pub',
      'upgrade',
      '--no-example',
      '--',
      'alpha',
    ]);
  });

  it('refuses a name, a version or an address that could be read as more than data', () => {
    const add = (fields: Record<string, string>) => () =>
      buildInvocation(DART, {
        name: 'alpha',
        section: 'dependencies',
        type: 'add',
        version: '1.0.0',
        ...fields,
      });

    for (const name of ['-x', '--directory=/', 'a b', 'dev:a', 'a:{}', '', 'ünicode']) {
      assert.throws(add({ name }), /not a package name/u, name);
      assert.throws(() => buildInvocation(DART, { name, type: 'remove' }), /not a package name/u);
    }

    for (const version of ['^1.0.0', '1.0', '1.0.0 <2.0.0', "1.0.0'", '1.0.0}', '']) {
      assert.throws(add({ version }), /not a version/u, version);
    }

    for (const hostedUrl of [
      "https://corp.example/pub/', version: any, x: '",
      'https://corp.example/pub/}',
      'https://corp.example/p ub/',
      'https://corp.example/pub/,x',
      'https://user:hunter2-PLANTED@corp.example/pub/',
      'https://corp.example/pub/?token=S3CR3T',
      'https://corp.example/pub/#x',
      'ftp://corp.example/pub/',
      'https://corp.example/%2e%2e/',
      'https://corp.example\\pub/',
      'https://[::1]/pub/',
    ]) {
      assert.throws(
        add({ hostedUrl }),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, /not passed to pub/u);
          assert.doesNotMatch(error.message, /hunter2|PLANTED|S3CR3T/u);
          return true;
        },
        hostedUrl,
      );
    }
  });
});

describe('pubEnvironment', () => {
  it('keeps the user’s own environment and sets FLUTTER_ROOT only to the Flutter the user chose', async () => {
    const base = { FLUTTER_ROOT: '/somewhere/else', PATH: '/usr/bin', PUB_CACHE: '/c' };

    const envOf = (result: ReturnType<typeof pubEnvironment>): NodeJS.ProcessEnv => {
      assert.ok('env' in result);

      return result.env;
    };

    assert.deepEqual(
      envOf(
        pubEnvironment(base, 'linux', {
          workspaceFolders: [],
          cwd: '/ws',
          flutterRoot: '/opt/flutter',
        }),
      ),
      { ...base, FLUTTER_ROOT: '/opt/flutter' },
    );
    assert.deepEqual(
      envOf(pubEnvironment(base, 'linux', { workspaceFolders: [], cwd: '/ws' })),
      base,
    );
    assert.equal(
      envOf(
        pubEnvironment({ ...base, PATH: 'C:\\Windows' }, 'win32', {
          workspaceFolders: [],
          cwd: 'C:\\ws',
        }),
      ).NoDefaultCurrentDirectoryInExePath,
      '1',
    );
    assert.equal(
      envOf(pubEnvironment(base, 'linux', { workspaceFolders: [], cwd: '/ws' })).PUB_ENVIRONMENT,
      undefined,
    );
  });

  itGivesNoPathEntryInTheWorkspace('git', (base, platform, cwd, workspaceFolders) =>
    pubEnvironment(base, platform, { cwd, workspaceFolders }),
  );
});

describe('scrubPubOutput', () => {
  it('hides the value of PUB_HOSTED_URL wherever pub repeats it, and every address’s path', () => {
    const value = 'https://user:hunter2-PLANTED@corp.example/S3CR3T-path';
    const output = scrubPubOutput(
      `Invalid PUB_HOSTED_URL="${value}": no user info.\nGot ${value}/api/packages/x`,
      { PUB_HOSTED_URL: value },
    );

    assert.doesNotMatch(output, /hunter2|PLANTED|S3CR3T/u);
    assert.match(output, /Invalid PUB_HOSTED_URL/u);
  });
});

describe('createPubRunner', () => {
  const node = process.execPath;
  const runner = (env: NodeJS.ProcessEnv) =>
    createPubRunner({ workspaceFolders: () => [], environment: () => env });

  it('starts a program only by its full path', async () => {
    const result = await runner({ PATH: process.env.PATH })(
      { args: ['--version'], command: 'dart' },
      process.cwd(),
    );

    assert.notEqual(result.code, 0);
    assert.match(result.output, /full path/u);
  });

  it('runs nothing while PUB_HOSTED_URL is one pub would refuse, and never repeats its value', async () => {
    const result = await runner({ PUB_HOSTED_URL: 'https://user:hunter2-PLANTED@corp.example' })(
      { args: ['-e', 'process.exit(0)'], command: node },
      process.cwd(),
    );

    assert.notEqual(result.code, 0);
    assert.match(result.output, /PUB_HOSTED_URL/u);
    assert.doesNotMatch(result.output, /hunter2|PLANTED/u);
  });

  it('passes FLUTTER_ROOT for Flutter’s own Dart, and scrubs what the program prints', async () => {
    const result = await runner({
      PATH: process.env.PATH,
      PUB_HOSTED_URL: 'https://corp.example/S3CR3T/',
    })(
      {
        args: ['-e', 'console.log(process.env.FLUTTER_ROOT + " " + process.env.PUB_HOSTED_URL)'],
        command: node,
      },
      process.cwd(),
      '/opt/flutter',
    );

    assert.equal(result.code, 0);
    assert.match(result.output, /^\/opt\/flutter /u);
    assert.doesNotMatch(result.output, /S3CR3T/u);
  });

  it('starts nothing when no PATH entry outside the workspace is left', async () => {
    const result = await runner({ PATH: '' })(
      { args: ['-e', 'console.log("started")'], command: node },
      process.cwd(),
    );

    assert.equal(result.code, 1);
    assert.match(result.output, /Nothing was run: no folder on the PATH/u);
    assert.doesNotMatch(result.output, /started/u);
  });

  it('gives the program a PATH without the entries of every workspace folder it is told of', async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'top marks dart workspace '));
    const kept = path.resolve(tmpdir(), 'top marks dart elsewhere');

    try {
      mkdirSync(path.join(workspace, 'app'));
      const result = await createPubRunner({
        environment: () => ({ PATH: [path.join(workspace, 'tools'), kept].join(path.delimiter) }),
        workspaceFolders: () => [workspace],
      })(
        { args: ['-e', 'console.log(process.env.PATH)'], command: node },
        path.join(workspace, 'app'),
      );

      assert.equal(result.code, 0, result.output);
      assert.equal(result.output.trim(), kept);
    } finally {
      rmSync(workspace, { force: true, recursive: true });
    }
  });
});

(process.platform === 'win32' ? describe.skip : describe)('dartVersionProbe', () => {
  it('asks Dart its version in the folder it is given, with the PATH rule pub runs under', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'top marks dart probe '));

    try {
      const workspace = path.join(root, 'repo');
      const storage = path.join(root, 'storage');
      const outside = path.join(root, 'elsewhere');
      const dart = path.join(root, 'dart');

      mkdirSync(workspace);
      mkdirSync(storage);
      writeFileSync(dart, '#!/bin/sh\necho "$* cwd=$(pwd) path=$PATH"\n');
      chmodSync(dart, 0o755);

      const folders: string[] = [];
      const probe = dartVersionProbe({
        environment: () => ({ PATH: [path.join(workspace, 'bin'), outside].join(':') }),
        folder: () => Promise.resolve(storage),
        workspaceFolders: () => folders,
      });

      // Read at each probe, not when the probe was made.
      folders.push(workspace);

      const result = await probe(dart);

      assert.equal(result.code, 0, result.output);
      assert.equal(result.output.trim(), `--version cwd=${storage} path=${outside}`);

      const refused = await dartVersionProbe({
        environment: () => ({ PATH: `.:${path.join(workspace, 'bin')}` }),
        folder: () => Promise.resolve(storage),
        workspaceFolders: () => [workspace],
      })(dart);

      assert.equal(refused.code, 1);
      assert.match(refused.output, /Nothing was run: no folder on the PATH/u);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});
