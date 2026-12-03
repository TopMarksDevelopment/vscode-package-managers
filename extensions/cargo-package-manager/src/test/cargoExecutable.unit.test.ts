import assert from 'node:assert/strict';

import type { CommandResult } from '../../../../src/family/extension/commandRunner';
import {
  CARGO_PATH_SETTING,
  CargoLocator,
  interpretProbe,
  MINIMUM_CARGO,
  parseCargoVersion,
} from '../extension/cargoExecutable';

describe('parseCargoVersion', () => {
  it('reads a release, a nightly and a build with no date', () => {
    assert.deepEqual(parseCargoVersion('cargo 1.97.0 (c980f4866 2026-06-30)\n'), {
      major: 1,
      minor: 97,
      text: '1.97.0',
    });
    assert.deepEqual(parseCargoVersion('cargo 1.99.0-nightly (abc 2026-09-01)'), {
      major: 1,
      minor: 99,
      text: '1.99.0-nightly',
    });
    assert.equal(parseCargoVersion('cargo 1.66.1')?.minor, 66);
  });

  it('finds the line among what rustup prints around it, and reads nothing else', () => {
    assert.equal(
      parseCargoVersion('info: syncing channel updates\ncargo 1.90.0 (x 2025-01-01)\n')?.text,
      '1.90.0',
    );
    assert.equal(parseCargoVersion(''), undefined);
    assert.equal(parseCargoVersion('cargo banana'), undefined);
    assert.equal(parseCargoVersion('not cargo 1.2.3'), undefined);
  });
});

describe('interpretProbe', () => {
  const ok = (output: string): CommandResult => ({ code: 0, output });

  it('accepts a Cargo that has `cargo remove`, and says what is too old', () => {
    assert.deepEqual(interpretProbe('/bin/cargo', ok('cargo 1.97.0 (a 2026-01-01)')), {
      available: true,
      executable: '/bin/cargo',
      version: '1.97.0',
    });
    const old = interpretProbe('/bin/cargo', ok('cargo 1.65.0 (a 2022-01-01)'));

    assert.equal(old.available, false);
    assert.match(old.available ? '' : old.reason, /1\.65\.0 is not supported.*1\.66/u);
    assert.equal(MINIMUM_CARGO.minor, 66);
  });

  it('says why a program that is missing, fails or answers nonsense cannot be used', () => {
    const missing = interpretProbe('/nope/cargo', { code: 1, output: 'spawn /nope/cargo ENOENT' });
    const failed = interpretProbe('/bin/cargo', { code: 101, output: 'error: boom\nmore' });
    const odd = interpretProbe('/bin/cargo', ok('hello'));

    for (const status of [missing, failed, odd]) {
      assert.equal(status.available, false);
    }

    assert.match(missing.available ? '' : missing.reason, /not found at \/nope\/cargo/u);
    assert.match(failed.available ? '' : failed.reason, /could not be run: error: boom/u);
    assert.match(odd.available ? '' : odd.reason, /version could not be read/u);
  });
});

describe('CargoLocator', () => {
  const files = (...found: string[]) => ({
    isFile: (location: string) => found.includes(location),
  });
  const fine = (): Promise<CommandResult> =>
    Promise.resolve({ code: 0, output: 'cargo 1.97.0 (a 2026-01-01)' });

  it('looks for cargo on the absolute entries of the PATH and asks each program once', async () => {
    const probed: string[] = [];
    const locator = new CargoLocator({
      workspaceFolders: () => [],
      configuredPath: () => undefined,
      environment: () => ({ PATH: 'relative/bin:/usr/bin:/opt/cargo/bin' }),
      ...files('/opt/cargo/bin/cargo', 'relative/bin/cargo'),
      platform: 'linux',
      probe: (executable) => {
        probed.push(executable);
        return fine();
      },
    });

    assert.deepEqual(await locator.status(), {
      available: true,
      executable: '/opt/cargo/bin/cargo',
      version: '1.97.0',
    });
    await locator.status();
    assert.deepEqual(probed, ['/opt/cargo/bin/cargo']);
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
    const configured = new CargoLocator({
      workspaceFolders: () => [],
      configuredPath: () => '/home/me/.cargo/bin/cargo',
      environment: () => ({}),
      probe,
    });

    assert.equal((await configured.status()).available, true);
    assert.deepEqual(probed, ['/home/me/.cargo/bin/cargo']);

    for (const hostile of ['./target/cargo', 'bin/cargo', '../cargo', '~/cargo']) {
      const status = await new CargoLocator({
        workspaceFolders: () => [],
        configuredPath: () => hostile,
        environment: () => ({}),
        probe,
      }).status();

      assert.equal(status.available, false, hostile);
      assert.match(status.available ? '' : status.reason, new RegExp(CARGO_PATH_SETTING, 'u'));
    }

    assert.equal(probed.length, 1, 'a refused path is never run');
  });

  it('says cargo is not on the PATH, and survives a probe that throws', async () => {
    const none = await new CargoLocator({
      workspaceFolders: () => [],
      configuredPath: () => undefined,
      environment: () => ({ PATH: '/usr/bin' }),
      ...files(),
      platform: 'linux',
      probe: fine,
    }).status();
    const thrown = await new CargoLocator({
      workspaceFolders: () => [],
      configuredPath: () => '/bin/cargo',
      environment: () => ({}),
      probe: () => Promise.reject(new Error('spawn failed for https://u:S3CRET@host/x')),
    }).status();

    assert.equal(none.available, false);
    assert.match(none.available ? '' : none.reason, /not found on the PATH.*cargoPath/u);
    assert.equal(thrown.available, false);
    assert.doesNotMatch(thrown.available ? '' : thrown.reason, /S3CRET/u);
  });
});
