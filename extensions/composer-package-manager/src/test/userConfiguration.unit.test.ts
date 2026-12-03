import assert from 'node:assert/strict';

import { composerHome, readUserConfiguration } from '../extension/userConfiguration';
import type { UserFiles } from '../extension/userConfiguration';

const SECRET = 'tok-S3CR3T-9f2b';

describe('composerHome', () => {
  const none = (): boolean => false;
  const directories =
    (...found: string[]) =>
    (path: string): boolean =>
      found.includes(path);

  it('is COMPOSER_HOME when it is set, wherever the system is', () => {
    for (const platform of ['win32', 'linux', 'darwin'] as const) {
      assert.equal(
        composerHome({ APPDATA: 'C:\\a', COMPOSER_HOME: '/custom', HOME: '/h' }, platform, none),
        '/custom',
        platform,
      );
    }
  });

  it('is %APPDATA%\\Composer on Windows, with its slashes turned round and none left at the end', () => {
    assert.equal(
      composerHome({ APPDATA: 'C:\\Users\\me\\AppData\\Roaming\\' }, 'win32', none),
      'C:/Users/me/AppData/Roaming/Composer',
    );
    assert.equal(composerHome({}, 'win32', none), undefined);
  });

  it('is ~/.composer where the system does not use XDG', () => {
    assert.equal(composerHome({ HOME: '/home/me' }, 'linux', none), '/home/me/.composer');
    assert.equal(composerHome({ HOME: '/home/me/' }, 'darwin', none), '/home/me/.composer');
  });

  it('is the XDG config folder where the system uses XDG, unless ~/.composer is there already', () => {
    assert.equal(
      composerHome({ HOME: '/home/me', XDG_CONFIG_HOME: '/cfg' }, 'linux', none),
      '/cfg/composer',
    );
    assert.equal(
      composerHome({ HOME: '/home/me', XDG_RUNTIME_DIR: '/run' }, 'linux', none),
      '/home/me/.config/composer',
    );
    assert.equal(
      composerHome({ HOME: '/home/me' }, 'linux', directories('/etc/xdg')),
      '/home/me/.config/composer',
    );
    assert.equal(
      composerHome(
        { HOME: '/home/me', XDG_CONFIG_HOME: '/cfg' },
        'linux',
        directories('/home/me/.composer'),
      ),
      '/home/me/.composer',
    );
    assert.equal(
      composerHome(
        { HOME: '/home/me', XDG_CONFIG_HOME: '/cfg' },
        'linux',
        directories('/cfg/composer', '/home/me/.composer'),
      ),
      '/cfg/composer',
    );
  });

  it('ignores a COMPOSER_HOME, HOME, XDG_CONFIG_HOME or APPDATA that is not absolute, which would be read in whichever folder the host runs in', () => {
    assert.equal(
      composerHome({ COMPOSER_HOME: '.composer', HOME: '/home/me' }, 'linux', none),
      '/home/me/.composer',
    );
    assert.equal(composerHome({ COMPOSER_HOME: 'ws/.composer' }, 'darwin', none), undefined);
    assert.equal(composerHome({ HOME: 'home' }, 'linux', none), undefined);
    assert.equal(
      composerHome({ HOME: '/home/me', XDG_CONFIG_HOME: '.config' }, 'linux', none),
      '/home/me/.config/composer',
    );
    assert.equal(composerHome({ APPDATA: 'AppData' }, 'win32', none), undefined);
    assert.equal(
      composerHome({ APPDATA: 'C:\\a', COMPOSER_HOME: '.composer' }, 'win32', none),
      'C:/a/Composer',
    );
    assert.equal(
      composerHome({ COMPOSER_HOME: 'C:\\Users\\me\\composer' }, 'win32', none),
      'C:\\Users\\me\\composer',
    );
  });

  it('is nothing when the system says nothing to work it out from', () => {
    assert.equal(composerHome({}, 'linux', none), undefined);
  });
});

describe('readUserConfiguration', () => {
  const files = (contents: Record<string, string>): UserFiles => ({
    isDirectory: () => false,
    readFile: (path) => Promise.resolve(contents[path]),
  });
  const home = { COMPOSER_HOME: '/home/composer' };

  it('reads the global repositories and auth, and COMPOSER_AUTH apart from them', async () => {
    const user = await readUserConfiguration(
      {
        ...home,
        COMPOSER_AUTH: JSON.stringify({ bearer: { 'env.test': 'e' } }),
      },
      'linux',
      files({
        '/home/composer/auth.json': JSON.stringify({
          'http-basic': { 'global.test': { password: 'p', username: 'u' } },
        }),
        '/home/composer/config.json': JSON.stringify({
          repositories: { mirror: { type: 'composer', url: 'https://mirror.test' } },
        }),
      }),
    );

    assert.equal(user.home, '/home/composer');
    assert.deepEqual(user.globalAuth.hosts().basic, ['global.test']);
    assert.deepEqual(user.environmentAuth.hosts().bearer, ['env.test']);
    assert.equal(user.repositories.length, 1);
    assert.deepEqual(user.warnings, []);
  });

  it('has nothing to read when there are no files and no environment', async () => {
    const user = await readUserConfiguration(home, 'linux', files({}));

    assert.deepEqual(user.repositories, []);
    assert.deepEqual(user.globalAuth.hosts().basic, []);
    assert.deepEqual(user.warnings, []);
  });

  it('ignores a file or COMPOSER_AUTH that is not JSON, with a warning that does not quote it', async () => {
    const user = await readUserConfiguration(
      { ...home, COMPOSER_AUTH: `{"bearer": {"a.test": "${SECRET}"} oops` },
      'linux',
      files({
        '/home/composer/auth.json': `{"http-basic": {"a.test": {"password": "${SECRET}"} oops`,
        '/home/composer/config.json': `{"repositories": [{"url": "https://u:${SECRET}@x.test"} oops`,
      }),
    );

    assert.deepEqual(user.warnings, [
      'The global config.json is not valid JSON, so it is ignored.',
      'The global auth.json is not valid JSON, so it is ignored.',
      'COMPOSER_AUTH is not valid JSON, so it is ignored.',
    ]);
    assert.doesNotMatch(JSON.stringify(user.warnings), new RegExp(SECRET, 'u'));
    assert.deepEqual(user.globalAuth.hosts().basic, []);
    assert.deepEqual(user.environmentAuth.hosts().bearer, []);
    assert.deepEqual(user.repositories, []);
  });
});
