import assert from 'node:assert/strict';

import type { CommandResult } from '../../../../src/family/extension/commandRunner';
import {
  DART_PATH_SETTING,
  DartLocator,
  FLUTTER_SDK_PATH_SETTING,
  interpretProbe,
  MINIMUM_DART,
  parseDartVersion,
  parseFlutterVersion,
} from '../extension/dartExecutable';

const DART_LINE =
  'Dart SDK version: 3.14.1 (stable) (Tue Nov 17 00:01:24 2026 -0800) on "linux_x64"';

describe('parseDartVersion', () => {
  it('reads the line Dart 3.14.1 printed, a dev build and a beta', () => {
    assert.deepEqual(parseDartVersion(`${DART_LINE}\n`), {
      major: 3,
      minor: 14,
      patch: 1,
      text: '3.14.1',
    });
    assert.equal(
      parseDartVersion('Dart SDK version: 3.15.0-12.0.dev (dev)')?.text,
      '3.15.0-12.0.dev',
    );
    assert.equal(parseDartVersion('Dart SDK version: 3.15.0-1.2.beta (beta)')?.minor, 15);
  });

  it('reads nothing else, and nothing that only looks like it', () => {
    assert.equal(parseDartVersion(''), undefined);
    assert.equal(parseDartVersion('Flutter 3.50.0'), undefined);
    assert.equal(parseDartVersion('not Dart SDK version: 3.1.0'), undefined);
    assert.equal(parseDartVersion(`Dart SDK version: ${'9'.repeat(40)}.1.0`), undefined);
  });
});

describe('interpretProbe', () => {
  const ok = (output: string): CommandResult => ({ code: 0, output });

  it('accepts a Dart with workspaces (3.6), and says what is too old', () => {
    assert.deepEqual(interpretProbe('/sdk/bin/dart', ok(DART_LINE)), {
      available: true,
      executable: '/sdk/bin/dart',
      version: '3.14.1',
    });
    const old = interpretProbe('/sdk/bin/dart', ok('Dart SDK version: 3.5.4 (stable)'));

    assert.equal(old.available, false);
    assert.match(old.available ? '' : old.reason, /3\.5\.4 is not supported.*3\.6/u);
    assert.deepEqual(MINIMUM_DART, { major: 3, minor: 6 });
  });

  it('says why a program that is missing, fails or answers nonsense cannot be used', () => {
    const missing = interpretProbe('/nope/dart', { code: 1, output: 'spawn /nope/dart ENOENT' });
    const failed = interpretProbe('/sdk/bin/dart', { code: 255, output: 'boom\nmore' });
    const odd = interpretProbe('/sdk/bin/dart', ok('hello'));

    assert.match(missing.available ? '' : missing.reason, /not found at \/nope\/dart/u);
    assert.match(failed.available ? '' : failed.reason, /could not be run: boom/u);
    assert.match(odd.available ? '' : odd.reason, /version could not be read/u);
  });

  it('never repeats a secret the program printed when it failed', () => {
    const failed = interpretProbe('/sdk/bin/dart', {
      code: 1,
      output: 'Invalid PUB_HOSTED_URL="https://user:hunter2-PLANTED@corp.example/pub"',
    });

    assert.doesNotMatch(failed.available ? '' : failed.reason, /hunter2|PLANTED/u);
  });
});

describe('parseFlutterVersion', () => {
  it('reads flutterVersion, which is the key pub reads (seen with a stand-in Flutter root)', () => {
    assert.equal(
      parseFlutterVersion('{"frameworkVersion":"0.8.0","flutterVersion":"3.50.0"}'),
      '3.50.0',
    );
  });

  it('reads nothing from a file that is not JSON, has no such key or names no version', () => {
    for (const text of [
      '',
      'nope',
      '[]',
      '{"frameworkVersion":"3.50.0"}',
      '{"flutterVersion":1}',
    ]) {
      assert.equal(parseFlutterVersion(text), undefined);
    }

    assert.equal(parseFlutterVersion('{"flutterVersion":"3.50.0; rm -rf /"}'), undefined);
  });
});

describe('DartLocator', () => {
  const fine = (): Promise<CommandResult> => Promise.resolve({ code: 0, output: DART_LINE });
  const files =
    (...found: string[]) =>
    (location: string) =>
      found.includes(location);

  it('looks for dart on the absolute entries of the PATH only, and asks each program once', async () => {
    const probed: string[] = [];
    const locator = new DartLocator({
      workspaceFolders: () => [],
      configuredDartPath: () => undefined,
      configuredFlutterSdkPath: () => undefined,
      environment: () => ({ PATH: '.:bin:/usr/lib/dart/bin' }),
      isFile: files('bin/dart', './dart', '/usr/lib/dart/bin/dart'),
      platform: 'linux',
      probe: (executable) => {
        probed.push(executable);
        return fine();
      },
    });

    const first = await locator.status('dart');
    await locator.status('dart');

    assert.deepEqual(first, {
      available: true,
      executable: '/usr/lib/dart/bin/dart',
      version: '3.14.1',
    });
    assert.deepEqual(probed, ['/usr/lib/dart/bin/dart']);
  });

  it('refuses a planted relative dartPath, which would be resolved inside the workspace', async () => {
    const probed: string[] = [];
    const locator = new DartLocator({
      workspaceFolders: () => [],
      configuredDartPath: () => 'tools/dart',
      configuredFlutterSdkPath: () => undefined,
      environment: () => ({ PATH: '/usr/bin' }),
      isFile: () => true,
      platform: 'linux',
      probe: (executable) => {
        probed.push(executable);
        return fine();
      },
    });

    const status = await locator.status('dart');

    assert.equal(status.available, false);
    assert.match(status.available ? '' : status.reason, new RegExp(DART_PATH_SETTING, 'u'));
    assert.deepEqual(probed, []);
  });

  it('uses Flutter’s own Dart, from the SDK the user chose, never the flutter launcher', async () => {
    const probed: string[] = [];
    const locator = new DartLocator({
      workspaceFolders: () => [],
      configuredDartPath: () => '/usr/lib/dart/bin/dart',
      configuredFlutterSdkPath: () => '/opt/flutter',
      environment: () => ({ PATH: '/usr/bin' }),
      isFile: files('/opt/flutter/bin/cache/dart-sdk/bin/dart'),
      platform: 'linux',
      probe: (executable) => {
        probed.push(executable);
        return Promise.resolve({ code: 0, output: 'Dart SDK version: 3.14.0 (stable)' });
      },
      readText: (location) =>
        Promise.resolve(
          location === '/opt/flutter/bin/cache/flutter.version.json'
            ? '{"flutterVersion":"3.50.0"}'
            : undefined,
        ),
    });

    assert.deepEqual(await locator.status('flutter'), {
      available: true,
      executable: '/opt/flutter/bin/cache/dart-sdk/bin/dart',
      flutter: { root: '/opt/flutter', version: '3.50.0' },
      version: '3.14.0',
    });
    assert.deepEqual(probed, ['/opt/flutter/bin/cache/dart-sdk/bin/dart']);
  });

  it('finds the Flutter SDK from the launcher on the PATH, through a symbolic link, without running it', async () => {
    const probed: string[] = [];
    const locator = new DartLocator({
      workspaceFolders: () => [],
      configuredDartPath: () => undefined,
      configuredFlutterSdkPath: () => undefined,
      environment: () => ({ PATH: 'flutter/bin:/usr/local/bin' }),
      isFile: files(
        'flutter/bin/flutter',
        '/usr/local/bin/flutter',
        '/home/u/flutter/bin/cache/dart-sdk/bin/dart',
      ),
      platform: 'linux',
      probe: (executable) => {
        probed.push(executable);
        return fine();
      },
      realPath: (location) =>
        location === '/usr/local/bin/flutter' ? '/home/u/flutter/bin/flutter' : location,
    });

    const status = await locator.status('flutter');

    assert.equal(status.available && status.flutter?.root, '/home/u/flutter');
    assert.deepEqual(probed, ['/home/u/flutter/bin/cache/dart-sdk/bin/dart']);
  });

  it('refuses a Flutter whose cache holds no Dart yet, rather than running the launcher to fetch one', async () => {
    const locator = new DartLocator({
      workspaceFolders: () => [],
      configuredDartPath: () => undefined,
      configuredFlutterSdkPath: () => '/opt/flutter',
      isFile: () => false,
      platform: 'linux',
      probe: () => assert.fail('nothing is run'),
    });
    const status = await locator.status('flutter');

    assert.match(status.available ? '' : status.reason, /run `flutter` once/u);
  });

  // A Flutter SDK's `bin/dart` is a launcher that downloads the Dart SDK, runs pub and `git fetch`
  // before it runs Dart. A Dart project found it as `dart` on the PATH of Linux or macOS; it uses
  // that SDK's cached Dart instead, never the launcher.
  describe('a Flutter SDK’s bin/dart, found for a Dart project', () => {
    const locatorWith = (
      configured: string | undefined,
      present: readonly string[],
      probed: string[],
    ): DartLocator =>
      new DartLocator({
        workspaceFolders: () => [],
        configuredDartPath: () => configured,
        configuredFlutterSdkPath: () => undefined,
        environment: () => ({ PATH: '/usr/local/bin' }),
        isFile: files(...present),
        platform: 'linux',
        probe: (executable) => {
          probed.push(executable);
          return fine();
        },
        realPath: (location) =>
          location === '/usr/local/bin/dart' ? '/home/u/flutter/bin/dart' : location,
      });
    const LAUNCHERS = [
      '/usr/local/bin/dart',
      '/home/u/flutter/bin/dart',
      '/home/u/flutter/bin/flutter',
      '/opt/flutter/bin/dart',
      '/opt/flutter/bin/flutter',
    ];

    it('uses the cached Dart of the SDK the launcher on the PATH belongs to', async () => {
      const probed: string[] = [];
      const status = await locatorWith(
        undefined,
        [...LAUNCHERS, '/home/u/flutter/bin/cache/dart-sdk/bin/dart'],
        probed,
      ).status('dart');

      assert.deepEqual(status, {
        available: true,
        executable: '/home/u/flutter/bin/cache/dart-sdk/bin/dart',
        version: '3.14.1',
      });
      assert.deepEqual(probed, ['/home/u/flutter/bin/cache/dart-sdk/bin/dart']);
    });

    it('does the same for a dartPath that names the launcher', async () => {
      const probed: string[] = [];

      await locatorWith(
        '/opt/flutter/bin/dart',
        [...LAUNCHERS, '/opt/flutter/bin/cache/dart-sdk/bin/dart'],
        probed,
      ).status('dart');

      assert.deepEqual(probed, ['/opt/flutter/bin/cache/dart-sdk/bin/dart']);
    });

    it('runs nothing while the cache holds no Dart, and says how to fetch it', async () => {
      const probed: string[] = [];
      const status = await locatorWith(undefined, LAUNCHERS, probed).status('dart');

      assert.equal(status.available, false);
      assert.match(
        status.available ? '' : status.reason,
        /^The Flutter SDK at \/home\/u\/flutter has no Dart in its cache yet: run `flutter` once/u,
      );
      assert.deepEqual(probed, []);
    });
  });

  it('refuses a flutterSdkPath that is relative, a bare name or quoted', async () => {
    for (const configured of ['flutter', 'sdk/flutter', '"/opt/flutter"', './flutter']) {
      const locator = new DartLocator({
        workspaceFolders: () => [],
        configuredDartPath: () => undefined,
        configuredFlutterSdkPath: () => configured,
        isFile: () => true,
        platform: 'linux',
        probe: () => assert.fail('nothing is run'),
      });
      const status = await locator.status('flutter');

      assert.equal(status.available, false, configured);
      assert.match(
        status.available ? '' : status.reason,
        new RegExp(FLUTTER_SDK_PATH_SETTING, 'u'),
      );
    }
  });

  it('on Windows starts only dart.exe, and names a batch file it was given as one', async () => {
    const locator = new DartLocator({
      workspaceFolders: () => [],
      configuredDartPath: () => 'C:\\tools\\dart.bat',
      configuredFlutterSdkPath: () => undefined,
      isFile: () => true,
      platform: 'win32',
      probe: () => assert.fail('nothing is run'),
    });
    const status = await locator.status('dart');

    assert.match(status.available ? '' : status.reason, /batch file/u);
  });

  it('forgets what it found when asked, so a new setting needs no reload', async () => {
    let runs = 0;
    const locator = new DartLocator({
      workspaceFolders: () => [],
      configuredDartPath: () => '/sdk/bin/dart',
      configuredFlutterSdkPath: () => undefined,
      isFile: () => true,
      platform: 'linux',
      probe: () => {
        runs += 1;
        return fine();
      },
    });

    await locator.status('dart');
    locator.clear();
    await locator.status('dart');
    assert.equal(runs, 2);
  });
});
