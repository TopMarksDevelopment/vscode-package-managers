import assert from 'node:assert/strict';

import type { CommandResult } from '../../../../src/family/extension/commandRunner';
import {
  GO_PATH_SETTING,
  GoLocator,
  interpretProbe,
  MINIMUM_GO,
  parseGoVersion,
} from '../extension/goExecutable';

describe('parseGoVersion', () => {
  it('reads a release, a release candidate and a build for another system', () => {
    assert.deepEqual(parseGoVersion('go version go1.24.7 linux/amd64\n'), {
      major: 1,
      minor: 24,
      text: '1.24.7',
    });
    assert.deepEqual(parseGoVersion('go version go1.25rc1 darwin/arm64'), {
      major: 1,
      minor: 25,
      text: '1.25rc1',
    });
    assert.equal(parseGoVersion('go version go1.21.0 windows/amd64')?.minor, 21);
    assert.equal(parseGoVersion('go version go1.22 linux/amd64')?.text, '1.22');
  });

  it('finds the line among what is printed around it, and reads nothing else', () => {
    assert.equal(
      parseGoVersion('go: downloading go1.99 (linux/amd64)\ngo version go1.24.7 linux/amd64\n')
        ?.text,
      '1.24.7',
    );
    assert.equal(parseGoVersion(''), undefined);
    assert.equal(parseGoVersion('go version banana'), undefined);
    assert.equal(parseGoVersion('not go version go1.2.3 x'), undefined);
  });
});

describe('interpretProbe', () => {
  const ok = (output: string): CommandResult => ({ code: 0, output });

  it('accepts a Go that reads GOTOOLCHAIN, and says what is too old', () => {
    assert.deepEqual(interpretProbe('/bin/go', ok('go version go1.24.7 linux/amd64')), {
      available: true,
      executable: '/bin/go',
      version: '1.24.7',
    });
    const old = interpretProbe('/bin/go', ok('go version go1.20.14 linux/amd64'));

    assert.equal(old.available, false);
    assert.match(old.available ? '' : old.reason, /1\.20\.14 is not supported.*1\.21/u);
    assert.equal(MINIMUM_GO.minor, 21);
  });

  it('says why a program that is missing, fails or answers nonsense cannot be used', () => {
    const missing = interpretProbe('/nope/go', { code: 1, output: 'spawn /nope/go ENOENT' });
    const failed = interpretProbe('/bin/go', { code: 2, output: 'go: boom\nmore' });
    const odd = interpretProbe('/bin/go', ok('hello'));

    for (const status of [missing, failed, odd]) {
      assert.equal(status.available, false);
    }

    assert.match(missing.available ? '' : missing.reason, /not found at \/nope\/go/u);
    assert.match(failed.available ? '' : failed.reason, /could not be run: go: boom/u);
    assert.match(odd.available ? '' : odd.reason, /version could not be read/u);
  });
});

describe('GoLocator', () => {
  const files = (...found: string[]) => ({
    isFile: (location: string) => found.includes(location),
  });
  const fine = (): Promise<CommandResult> =>
    Promise.resolve({ code: 0, output: 'go version go1.24.7 linux/amd64' });

  it('looks for go on the absolute entries of the PATH and asks each program once', async () => {
    const probed: string[] = [];
    const locator = new GoLocator({
      workspaceFolders: () => [],
      configuredPath: () => undefined,
      environment: () => ({ PATH: 'relative/bin:/usr/bin:/usr/local/go/bin' }),
      ...files('/usr/local/go/bin/go', 'relative/bin/go'),
      platform: 'linux',
      probe: (executable) => {
        probed.push(executable);
        return fine();
      },
    });

    assert.deepEqual(await locator.status(), {
      available: true,
      executable: '/usr/local/go/bin/go',
      version: '1.24.7',
    });
    await locator.status();
    assert.deepEqual(probed, ['/usr/local/go/bin/go']);
    locator.clear();
    await locator.status();
    assert.equal(probed.length, 2);
  });

  it('uses the configured absolute path, and refuses one inside the workspace without running it', async () => {
    const probed: string[] = [];
    const probe = (executable: string): Promise<CommandResult> => {
      probed.push(executable);
      return fine();
    };
    const configured = new GoLocator({
      workspaceFolders: () => [],
      configuredPath: () => '/home/me/sdk/go/bin/go',
      environment: () => ({}),
      probe,
    });

    assert.equal((await configured.status()).available, true);
    assert.deepEqual(probed, ['/home/me/sdk/go/bin/go']);

    for (const hostile of ['./bin/go', 'bin/go', '../go', '~/go']) {
      const status = await new GoLocator({
        workspaceFolders: () => [],
        configuredPath: () => hostile,
        environment: () => ({}),
        probe,
      }).status();

      assert.equal(status.available, false, hostile);
      assert.match(status.available ? '' : status.reason, new RegExp(GO_PATH_SETTING, 'u'));
    }

    assert.equal(probed.length, 1, 'a refused path is never run');
  });

  it('says go is not on the PATH, and survives a probe that throws', async () => {
    const none = await new GoLocator({
      workspaceFolders: () => [],
      configuredPath: () => undefined,
      environment: () => ({ PATH: '/usr/bin' }),
      ...files(),
      platform: 'linux',
      probe: fine,
    }).status();
    const thrown = await new GoLocator({
      workspaceFolders: () => [],
      configuredPath: () => '/bin/go',
      environment: () => ({}),
      probe: () => Promise.reject(new Error('spawn failed for https://u:S3CRET@host/x')),
    }).status();

    assert.equal(none.available, false);
    assert.match(none.available ? '' : none.reason, /Go was not found on the PATH.*goPath/u);
    assert.equal(thrown.available, false);
    assert.doesNotMatch(thrown.available ? '' : thrown.reason, /S3CRET/u);
  });
});
