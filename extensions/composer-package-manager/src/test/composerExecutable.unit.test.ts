import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { CommandResult } from '../../../../src/family/extension/commandRunner';
import {
  chooseExecutable,
  COMPOSER_PATH_SETTING,
  ComposerLocator,
  findOnPath,
  interpretProbe,
  olderThanMinimumWarning,
  parseComposerVersion,
} from '../extension/composerExecutable';

describe('parseComposerVersion', () => {
  it('reads releases, prereleases and development builds', () => {
    assert.deepEqual(parseComposerVersion('Composer version 2.10.3 2026-08-27 13:34:23\n'), {
      major: 2,
      text: '2.10.3',
    });
    assert.deepEqual(parseComposerVersion('Composer version 2.9-dev+0e5 (dev)'), {
      major: 2,
      text: '2.9-dev+0e5',
    });
    assert.deepEqual(parseComposerVersion('Composer version 1.10.27 2023-09-29'), {
      major: 1,
      text: '1.10.27',
    });
  });

  it('finds the line among the warnings PHP and Composer print around it', () => {
    const output = [
      'PHP Warning:  Module "xdebug" is already loaded in Unknown on line 0',
      '\u001b[32mComposer\u001b[39m version \u001b[33m2.8.1\u001b[39m 2025-01-01 00:00:00',
      'Run the "diagnose" command to get more detailed diagnostics output.',
    ].join('\n');

    assert.deepEqual(parseComposerVersion(output), { major: 2, text: '2.8.1' });
  });

  it('reads nothing from output that is not a Composer version', () => {
    assert.equal(parseComposerVersion(''), undefined);
    assert.equal(parseComposerVersion('php: command not found'), undefined);
    assert.equal(parseComposerVersion('Composer version banana'), undefined);
  });
});

describe('chooseExecutable', () => {
  it('uses composer on the PATH unless a path is configured', () => {
    for (const unset of [undefined, '', '   ']) {
      assert.deepEqual(chooseExecutable(unset, 'linux'), { executable: 'composer' });
    }
  });

  it('accepts an absolute path and a bare command name', () => {
    assert.deepEqual(chooseExecutable(' /usr/local/bin/composer ', 'linux'), {
      executable: '/usr/local/bin/composer',
    });
    assert.deepEqual(chooseExecutable('C:\\Tools\\Composer\\composer.bat', 'win32'), {
      executable: 'C:\\Tools\\Composer\\composer.bat',
    });
    assert.deepEqual(chooseExecutable('composer2', 'linux'), { executable: 'composer2' });
  });

  it('refuses a relative path, which would be resolved inside the workspace', () => {
    for (const [value, platform] of [
      ['./composer.phar', 'linux'],
      ['bin/composer', 'linux'],
      ['..\\composer.bat', 'win32'],
      ['vendor\\bin\\composer', 'win32'],
      ['~/bin/composer', 'linux'],
    ] as const) {
      const choice = chooseExecutable(value, platform);

      assert.ok('reason' in choice, value);
      assert.match(choice.reason, /absolute path/u, value);
      assert.match(choice.reason, new RegExp(COMPOSER_PATH_SETTING, 'u'), value);
    }
  });

  it('refuses quotes and line breaks, which cannot be part of a path it can pass on safely', () => {
    for (const value of ['"C:\\Tools\\composer.bat"', '/usr/bin/composer\nrm']) {
      const choice = chooseExecutable(value, value.startsWith('"') ? 'win32' : 'linux');

      assert.ok('reason' in choice, value);
    }
  });

  it('refuses, on Windows, a path with a character cmd.exe would act on', () => {
    const choice = chooseExecutable('C:\\Tools 100%\\composer.bat', 'win32');

    assert.ok('reason' in choice);
    assert.match(choice.reason, /cmd\.exe/u);
    assert.deepEqual(chooseExecutable('/opt/100%/composer', 'linux'), {
      executable: '/opt/100%/composer',
    });
  });
});

describe('findOnPath', () => {
  const files = (...locations: string[]): { readonly isFile: (location: string) => boolean } => ({
    isFile: (location) => locations.includes(location),
  });

  it('finds the first match, trying the extensions cmd.exe runs in its own order', () => {
    const lookup = {
      environment: { Path: 'C:\\Windows;C:\\Tools;C:\\Other' },
      platform: 'win32' as const,
      ...files('C:\\Other\\composer.bat', 'C:\\Tools\\composer.cmd', 'C:\\Tools\\composer.bat'),
    };

    assert.equal(
      findOnPath('composer', { ...lookup, workspaceFolders: [] }),
      'C:\\Tools\\composer.bat',
    );
  });

  it('takes a name that already has an extension as it is', () => {
    const lookup = {
      environment: { PATH: 'C:\\Tools' },
      platform: 'win32' as const,
      ...files('C:\\Tools\\composer.bat', 'C:\\Tools\\composer.bat.exe'),
    };

    assert.equal(
      findOnPath('composer.bat', { ...lookup, workspaceFolders: [] }),
      'C:\\Tools\\composer.bat',
    );
  });

  it('never runs what is not a program, such as a script or the launcher without an extension', () => {
    const lookup = {
      environment: { PATH: 'C:\\Tools' },
      platform: 'win32' as const,
      ...files('C:\\Tools\\composer', 'C:\\Tools\\composer.phar', 'C:\\Tools\\composer.js'),
    };

    assert.equal(findOnPath('composer', { ...lookup, workspaceFolders: [] }), undefined);
  });

  it('skips relative and empty entries, which are the project when Composer runs there', () => {
    const lookup = {
      environment: {
        PATH: ['.', '', 'bin', '..\\tools', '"C:\\Quoted Dir"', 'C:\\Tools'].join(';'),
      },
      platform: 'win32' as const,
    };

    assert.equal(
      findOnPath('composer', {
        workspaceFolders: [],
        ...lookup,
        ...files('.\\composer.bat', 'bin\\composer.bat', 'C:\\Quoted Dir\\composer.bat'),
      }),
      'C:\\Quoted Dir\\composer.bat',
    );
    assert.equal(
      findOnPath('composer', {
        workspaceFolders: [],
        ...lookup,
        ...files('.\\composer.bat', 'bin\\composer.bat'),
      }),
      undefined,
    );
  });

  it('finds an executable on a POSIX PATH, and ignores relative entries there too', () => {
    const lookup = {
      environment: { PATH: '.:bin::/usr/local/bin:/usr/bin' },
      platform: 'linux' as const,
    };

    assert.equal(
      findOnPath('composer', {
        workspaceFolders: [],
        ...lookup,
        ...files('bin/composer', './composer', '/usr/bin/composer'),
      }),
      '/usr/bin/composer',
    );
    assert.equal(
      findOnPath('composer', {
        workspaceFolders: [],
        ...lookup,
        ...files('/usr/bin/composer.bat'),
      }),
      undefined,
    );
  });

  it('finds nothing when there is no PATH', () => {
    assert.equal(
      findOnPath('composer', {
        workspaceFolders: [],
        environment: {},
        platform: 'linux',
        ...files('/usr/bin/composer'),
      }),
      undefined,
    );
  });
});

describe('interpretProbe', () => {
  const ok = (output: string): CommandResult => ({ code: 0, output });
  const NOTICE =
    'Deprecation Notice: Constant E_STRICT is deprecated since 8.4 in phar:///usr/bin/composer/vendor/composer/pcre/src/Silencer.php:36';

  it('reads the version of Composer 2.7 on PHP 8.4 and later, which prints notices around it', () => {
    const output = [NOTICE, 'Composer version 2.7.9 2024-09-04 14:43:28', NOTICE, NOTICE].join(
      '\n',
    );

    assert.deepEqual(interpretProbe('/opt/composer', ok(output)), {
      available: true,
      executable: '/opt/composer',
      version: '2.7.9',
    });
  });

  it('gives the error, not a notice, as the reason Composer could not be run', () => {
    const status = interpretProbe('/opt/composer', {
      code: 255,
      output: [NOTICE, 'PHP Fatal error:  Uncaught Error: Class "Phar" not found', NOTICE].join(
        '\n',
      ),
    });

    assert.deepEqual(status, {
      available: false,
      reason: 'Composer could not be run: PHP Fatal error:  Uncaught Error: Class "Phar" not found',
    });
  });

  it('accepts Composer 2 and remembers which executable it was', () => {
    assert.deepEqual(interpretProbe('/opt/composer', ok('Composer version 2.10.3 2026-08-27')), {
      available: true,
      executable: '/opt/composer',
      version: '2.10.3',
    });
  });

  it('refuses Composer 1 and says why', () => {
    const status = interpretProbe('/opt/composer', ok('Composer version 1.10.27 2023-09-29'));

    assert.equal(status.available, false);
    assert.match('reason' in status ? status.reason : '', /Composer 1\.10\.27 is not supported/u);
  });

  it('says where Composer was not found when it could not be started', () => {
    const status = interpretProbe('/opt/missing', { code: 1, output: 'spawn /opt/missing ENOENT' });

    assert.equal(status.available, false);
    assert.match('reason' in status ? status.reason : '', /not found at \/opt\/missing/u);
    assert.match('reason' in status ? status.reason : '', new RegExp(COMPOSER_PATH_SETTING, 'u'));
  });

  it('says so when cmd.exe cannot find the file it was given', () => {
    const status = interpretProbe('C:\\Tools\\composer.bat', {
      code: 1,
      output: "'C:\\Tools\\composer.bat' is not recognized as an internal or external command,",
    });

    assert.match('reason' in status ? status.reason : '', /not found at C:\\Tools\\composer\.bat/u);
  });

  it('says so when cmd.exe cannot find the folder it was given', () => {
    const status = interpretProbe('C:\\nope\\composer.bat', {
      code: 1,
      output: 'The system cannot find the path specified.',
    });

    assert.match('reason' in status ? status.reason : '', /not found at C:\\nope\\composer\.bat/u);
  });

  it('quotes what a failing Composer or PHP said instead of guessing', () => {
    const status = interpretProbe('/opt/composer', {
      code: 1,
      output: "'php' is not recognized as an internal or external command,\r\noperable program",
    });

    assert.equal(status.available, false);
    assert.match('reason' in status ? status.reason : '', /'php' is not recognized/u);
  });

  it('does not accept a zero exit that printed no version', () => {
    const status = interpretProbe('/opt/composer', ok('hello'));

    assert.equal(status.available, false);
    assert.match('reason' in status ? status.reason : '', /version could not be read/u);
  });
});

describe('ComposerLocator', () => {
  function locator(
    configured: () => string | undefined,
    onPath: readonly string[] = ['/usr/bin/composer'],
  ): { readonly locator: ComposerLocator; readonly probed: string[] } {
    const probed: string[] = [];

    return {
      locator: new ComposerLocator({
        workspaceFolders: () => [],
        configuredPath: configured,
        environment: () => ({ PATH: '/usr/bin' }),
        isFile: (location) => onPath.includes(location),
        platform: 'linux',
        probe: (executable) => {
          probed.push(executable);
          return Promise.resolve({ code: 0, output: 'Composer version 2.7.1 2024-02-09' });
        },
      }),
      probed,
    };
  }

  it('runs composer --version once per executable, by its full path, however often it is asked', async () => {
    const { locator: found, probed } = locator(() => undefined);

    const statuses = await Promise.all([found.status(), found.status(), found.status()]);

    assert.deepEqual(probed, ['/usr/bin/composer']);
    assert.deepEqual(
      statuses.map((status) => status.available && status.executable),
      ['/usr/bin/composer', '/usr/bin/composer', '/usr/bin/composer'],
    );
  });

  it('says so, without running anything, when composer is not on the PATH', async () => {
    const { locator: found, probed } = locator(() => undefined, []);

    const status = await found.status();

    assert.equal(status.available, false);
    assert.match('reason' in status ? status.reason : '', /not found on the PATH/u);
    assert.deepEqual(probed, []);
  });

  it('says a Composer in a folder of the workspace was passed over, as one in the home folder is', async () => {
    const found = new ComposerLocator({
      configuredPath: () => undefined,
      environment: () => ({ PATH: '/home/u/.composer/bin:/usr/bin' }),
      isFile: (location) => location === '/home/u/.composer/bin/composer',
      platform: 'linux',
      probe: () => Promise.reject(new Error('not run')),
      workspaceFolders: () => ['/home/u'],
    });

    const status = await found.status();

    assert.equal(status.available, false);
    assert.match(
      'reason' in status ? status.reason : '',
      /^Composer was not found on the PATH outside the workspace: 1 folder on the PATH was passed over.*home folder.*composerPath\.$/u,
    );
  });

  it('probes a newly configured path and keeps the answer for the old one', async () => {
    let configured: string | undefined;
    const { locator: found, probed } = locator(() => configured);

    await found.status();
    configured = '/opt/composer2';
    const changed = await found.status();
    configured = undefined;
    await found.status();

    assert.deepEqual(probed, ['/usr/bin/composer', '/opt/composer2']);
    assert.equal(changed.available && changed.executable, '/opt/composer2');
  });

  it('looks a configured command name up on the PATH', async () => {
    const { locator: found, probed } = locator(() => 'composer2', ['/usr/bin/composer2']);

    await found.status();

    assert.deepEqual(probed, ['/usr/bin/composer2']);
  });

  it('does not run anything for a path it refuses', async () => {
    const { locator: found, probed } = locator(() => './composer.phar');

    const status = await found.status();

    assert.equal(status.available, false);
    assert.deepEqual(probed, []);
  });

  it('asks again after being cleared, so installing Composer needs no reload', async () => {
    const { locator: found, probed } = locator(() => undefined);

    await found.status();
    found.clear();
    await found.status();

    assert.deepEqual(probed, ['/usr/bin/composer', '/usr/bin/composer']);
  });
});

describe('the composerPath setting', () => {
  it('is machine-scoped, so a workspace cannot point it at its own binary', () => {
    const manifest = JSON.parse(
      readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'),
    ) as {
      contributes: { configuration: { properties: Record<string, { scope?: string }> } };
    };

    assert.equal(
      manifest.contributes.configuration.properties[COMPOSER_PATH_SETTING]?.scope,
      'machine',
    );
  });
});

describe('olderThanMinimumWarning', () => {
  it('says nothing from Composer 2.7.8 on, whatever follows the numbers', () => {
    for (const version of [
      '2.7.8',
      '2.7.9',
      '2.7.12',
      '2.8.0',
      '2.8.12',
      '2.10.3',
      '2.11.2',
      '2.9-dev+0e5',
      '3.0.0',
    ]) {
      assert.equal(olderThanMinimumWarning(version), undefined, version);
    }
  });

  it('warns at the boundary: 2.7.7 does, 2.7.8 does not', () => {
    assert.match(
      olderThanMinimumWarning('2.7.7') ?? '',
      /^Composer 2\.7\.7 is older than 2\.7\.8/u,
    );
    assert.equal(olderThanMinimumWarning('2.7.8'), undefined);
  });

  it('warns for every older Composer 2, with the one that explains why and what to do', () => {
    for (const version of ['2.2.32', '2.6.6', '2.7.0', '2.7.1', '2.7.7', '2.6-dev', '2.7-dev']) {
      const warning = olderThanMinimumWarning(version);

      assert.match(
        warning ?? '',
        new RegExp(`^Composer ${version.replaceAll('.', '\\.')} is older than 2\\.7\\.8`, 'u'),
        version,
      );
      assert.match(warning ?? '', /oldest this extension is tested with/u, version);
      assert.match(warning ?? '', /project's auth\.json beats COMPOSER_AUTH/u, version);
      assert.match(warning ?? '', /topMarksComposerPackageManager\.composerPath/u, version);
    }
  });

  it('says nothing about a version it cannot read, which the probe has already refused', () => {
    assert.equal(olderThanMinimumWarning(''), undefined);
    assert.equal(olderThanMinimumWarning('dev-main'), undefined);
  });
});
