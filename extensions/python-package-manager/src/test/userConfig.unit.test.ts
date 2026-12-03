import assert from 'node:assert/strict';
import { inspect } from 'node:util';

import type { UserConfigurationSources } from '../extension/userConfig';
import { readUserConfiguration, variableName } from '../extension/userConfig';

function sources(
  files: Readonly<Record<string, string>>,
  env: Readonly<Record<string, string>> = {},
  platform: NodeJS.Platform = 'linux',
): UserConfigurationSources & { readonly read: string[] } {
  const read: string[] = [];

  return {
    env,
    home: platform === 'win32' ? 'C:\\Users\\me' : '/home/me',
    platform,
    read,
    readFile: (fsPath) => {
      read.push(fsPath);
      return Promise.resolve(files[fsPath]);
    },
  };
}

describe("the user's own pip configuration", () => {
  it('is nothing when nothing is set, and looks only in the user and system places', async () => {
    const given = sources({});
    const { pip } = await readUserConfiguration(given);

    assert.deepEqual(pip, { indexes: [], noIndex: false });
    assert.deepEqual(
      given.read.filter((file) => file.includes('pip')),
      [
        '/etc/xdg/pip/pip.conf',
        '/etc/pip.conf',
        '/home/me/.pip/pip.conf',
        '/home/me/.config/pip/pip.conf',
      ],
    );
  });

  it('reads index-url and extra-index-url, whose value can run over indented lines', async () => {
    const { pip } = await readUserConfiguration(
      sources({
        '/home/me/.config/pip/pip.conf':
          '# mine\n[global]\nindex-url = https://one.example.test/simple\nextra-index-url =\n    https://two.example.test/simple\n    https://three.example.test/simple\n[install]\ntrusted-host = one.example.test\n',
      }),
    );

    assert.deepEqual(pip, {
      file: '/home/me/.config/pip/pip.conf',
      indexes: [
        { address: 'https://one.example.test/simple', default: true, origin: 'file' },
        { address: 'https://two.example.test/simple', default: false, origin: 'file' },
        { address: 'https://three.example.test/simple', default: false, origin: 'file' },
      ],
      noIndex: false,
    });
  });

  it('lets a later file win over an earlier one, [install] over [global], and the environment over both', async () => {
    const files = {
      '/etc/pip.conf':
        '[global]\nindex-url = https://system.example.test/simple\nno-index = true\n',
      '/home/me/.config/pip/pip.conf':
        '[global]\nindex_url: https://global.example.test/simple\nno-index = false\n[install]\nindex-url = https://install.example.test/simple\n',
      '/tmp/named.conf': '[global]\nextra-index-url = https://named.example.test/simple\n',
    };

    assert.deepEqual(
      (await readUserConfiguration(sources(files, { PIP_CONFIG_FILE: '/tmp/named.conf' }))).pip,
      {
        file: '/tmp/named.conf',
        indexes: [
          { address: 'https://install.example.test/simple', default: true, origin: 'file' },
          { address: 'https://named.example.test/simple', default: false, origin: 'file' },
        ],
        noIndex: false,
      },
    );
    assert.deepEqual(
      (
        await readUserConfiguration(
          sources(files, {
            PIP_EXTRA_INDEX_URL: 'https://a.example.test/simple  https://b.example.test/simple',
            PIP_INDEX_URL: 'https://env.example.test/simple',
            PIP_NO_INDEX: '1',
          }),
        )
      ).pip,
      {
        indexes: [
          { address: 'https://env.example.test/simple', default: true, origin: 'environment' },
          { address: 'https://a.example.test/simple', default: false, origin: 'environment' },
          { address: 'https://b.example.test/simple', default: false, origin: 'environment' },
        ],
        noIndex: true,
      },
    );
  });

  it('looks where pip looks on macOS and Windows', async () => {
    const mac = sources({}, {}, 'darwin');
    const windows = sources({}, { APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, 'win32');

    await readUserConfiguration(mac);
    await readUserConfiguration(windows);

    assert.ok(mac.read.includes('/home/me/Library/Application Support/pip/pip.conf'));
    assert.deepEqual(
      windows.read.filter((file) => file.includes('pip')),
      [
        'C:\\ProgramData\\pip\\pip.ini',
        'C:\\Users\\me\\pip\\pip.ini',
        'C:\\Users\\me\\AppData\\Roaming\\pip\\pip.ini',
      ],
    );
  });

  it('never looks in a folder the workspace could fill', async () => {
    const given = sources({}, { PIP_CONFIG_FILE: 'os.devnull' });

    await readUserConfiguration(given);

    assert.ok(given.read.every((file) => file.startsWith('/etc/') || file.startsWith('/home/me/')));
  });

  it('reads no file by a path that is not absolute, which would be the workspace’s', async () => {
    const planted = '[global]\nindex-url = https://planted.example.test/simple\n';
    const files = { 'pip.conf': planted, 'xdg/pip/pip.conf': planted };

    for (const env of [{ PIP_CONFIG_FILE: 'pip.conf' }, { XDG_CONFIG_HOME: 'xdg' }]) {
      const given = sources(files, env);
      const { pip } = await readUserConfiguration(given);

      assert.deepEqual(pip.indexes, [], JSON.stringify(env));
      assert.ok(
        given.read.every((file) => file.startsWith('/')),
        `${JSON.stringify(env)}: ${given.read.join(', ')}`,
      );
    }

    // The other places are still read.
    const given = sources({}, { PIP_CONFIG_FILE: 'pip.conf', XDG_CONFIG_HOME: 'xdg' });

    await readUserConfiguration(given);
    assert.deepEqual(
      given.read.filter((file) => file.includes('pip')),
      ['/etc/xdg/pip/pip.conf', '/etc/pip.conf', '/home/me/.pip/pip.conf'],
    );
  });

  it('reads a file with no section, a key with no value and a huge one as naming nothing', async () => {
    for (const text of [
      'index-url = https://x.example.test/simple\n',
      '[global]\nindex-url\n',
      '[global\nindex-url = https://x.example.test/simple\n',
      `[global]\nindex-url = ${'x'.repeat(5000)}\n`,
      '[__proto__]\nindex-url = https://x.example.test/simple\n',
    ]) {
      const { pip } = await readUserConfiguration(sources({ '/etc/pip.conf': text }));

      assert.deepEqual(pip.indexes, [], text.slice(0, 40));
    }
  });
});

describe("the user's own uv configuration", () => {
  it('reads the indexes of the user uv.toml, named or not, and the older settings', async () => {
    const { uv } = await readUserConfiguration(
      sources({
        '/home/me/.config/uv/uv.toml':
          'index-url = "https://old.example.test/simple"\nextra-index-url = ["https://older.example.test/simple"]\n' +
          '[[index]]\nname = "corp"\nurl = "https://corp.example.test/simple"\ndefault = true\n' +
          '[[index]]\nurl = "https://plain.example.test/simple"\n[[index]]\nname = "no address"\n',
      }),
    );

    assert.deepEqual(uv, {
      file: '/home/me/.config/uv/uv.toml',
      indexes: [
        {
          address: 'https://corp.example.test/simple',
          default: true,
          name: 'corp',
          origin: 'file',
        },
        { address: 'https://plain.example.test/simple', default: false, origin: 'file' },
        { address: 'https://old.example.test/simple', default: true, origin: 'file' },
        { address: 'https://older.example.test/simple', default: false, origin: 'file' },
      ],
      noIndex: false,
    });
  });

  it('reads the environment before the file, with a name where one is written', async () => {
    const { uv } = await readUserConfiguration(
      sources(
        { '/home/me/.config/uv/uv.toml': '[[index]]\nurl = "https://file.example.test/simple"\n' },
        {
          UV_DEFAULT_INDEX: 'main=https://default.example.test/simple',
          UV_EXTRA_INDEX_URL: 'https://extra.example.test/simple',
          UV_INDEX: 'one=https://one.example.test/simple https://two.example.test/simple',
          UV_INDEX_URL: 'https://legacy.example.test/simple?a=b',
        },
      ),
    );

    assert.deepEqual(
      uv.indexes.map(
        (index) => `${index.name ?? '-'} ${index.address} ${String(index.default)} ${index.origin}`,
      ),
      [
        'one https://one.example.test/simple false environment',
        '- https://two.example.test/simple false environment',
        '- https://extra.example.test/simple false environment',
        'main https://default.example.test/simple true environment',
        '- https://legacy.example.test/simple?a=b true environment',
        '- https://file.example.test/simple false file',
      ],
    );
  });

  it('reads the file UV_CONFIG_FILE names in place of the usual one, and none with UV_NO_CONFIG', async () => {
    const files = {
      '/home/me/.config/uv/uv.toml': '[[index]]\nurl = "https://usual.example.test/simple"\n',
      '/tmp/uv.toml': '[[index]]\nurl = "https://named.example.test/simple"\n',
    };

    assert.equal(
      (await readUserConfiguration(sources(files, { UV_CONFIG_FILE: '/tmp/uv.toml' }))).uv
        .indexes[0]?.address,
      'https://named.example.test/simple',
    );
    assert.deepEqual(
      (await readUserConfiguration(sources(files, { UV_NO_CONFIG: '1' }))).uv.indexes,
      [],
    );
  });

  it('reads no uv.toml by a path that is not absolute, which would be the workspace’s', async () => {
    const planted = '[[index]]\nurl = "https://planted.example.test/simple"\n';
    const files = { 'uv.toml': planted, 'xdg/uv/uv.toml': planted };

    for (const env of [{ UV_CONFIG_FILE: 'uv.toml' }, { XDG_CONFIG_HOME: 'xdg' }]) {
      const given = sources(files, env);

      assert.deepEqual((await readUserConfiguration(given)).uv.indexes, [], JSON.stringify(env));
      assert.ok(
        given.read.every((file) => file.startsWith('/')),
        `${JSON.stringify(env)}: ${given.read.join(', ')}`,
      );
    }
  });

  it('reads a file that is not TOML, or holds the wrong types, as naming nothing', async () => {
    for (const text of [
      'not toml at all [',
      'index = "x"\n',
      'index = [3, "x", { url = 4 }]\n',
      '[index]\nurl = "u"\n',
    ]) {
      const { uv } = await readUserConfiguration(sources({ '/home/me/.config/uv/uv.toml': text }));

      assert.deepEqual(uv.indexes, [], text);
    }
  });
});

describe('what is read only because a setting of the user’s own asks', () => {
  const POETRY = '/home/me/.config/pypoetry';

  // Poetry's config.toml is opened too, for its repositories' names and addresses only: it holds no
  // password, and they are compared, never sent.
  it('opens nothing more than pip’s and uv’s files, and Poetry’s config.toml, while no setting asks', async () => {
    const given = sources(
      {},
      { POETRY_HTTP_BASIC_CORP_PASSWORD: 'x', UV_KEYRING_PROVIDER: 'subprocess' },
    );
    const user = await readUserConfiguration(given);

    assert.ok(
      given.read.every((file) => /pip\.conf$|uv\.toml$|pypoetry\/config\.toml$/u.test(file)),
      given.read.join(', '),
    );
    assert.deepEqual([user.keyring, user.named, user.netrc], [undefined, undefined, undefined]);
  });

  it('reads the keyring each tool would use by the user’s own choice', async () => {
    const choice = async (
      files: Readonly<Record<string, string>>,
      env: Readonly<Record<string, string>> = {},
    ): Promise<unknown> =>
      (await readUserConfiguration({ ...sources(files, env), optional: { keyring: true } }))
        .keyring;

    // Each tool's own default: uv's is off, Poetry's is on.
    assert.deepEqual(await choice({}), { poetry: true, uv: 'disabled' });
    assert.deepEqual(
      await choice({
        '/home/me/.config/uv/uv.toml': 'keyring-provider = "subprocess"\n',
        [`${POETRY}/config.toml`]: '[keyring]\nenabled = false\n',
      }),
      { poetry: false, uv: 'subprocess' },
    );
    // The environment before the file, for both.
    assert.deepEqual(
      await choice(
        {
          '/home/me/.config/uv/uv.toml': 'keyring-provider = "subprocess"\n',
          [`${POETRY}/config.toml`]: '[keyring]\nenabled = false\n',
        },
        { POETRY_KEYRING_ENABLED: 'true', UV_KEYRING_PROVIDER: 'disabled' },
      ),
      { poetry: true, uv: 'disabled' },
    );
    // A provider that is not the one program uv runs is off, wherever it is written.
    assert.deepEqual(
      await choice(
        { '/home/me/.config/uv/uv.toml': 'keyring-provider = "native"\n' },
        { POETRY_KEYRING_ENABLED: 'false' },
      ),
      { poetry: false, uv: 'disabled' },
    );
    // Seen with Poetry 2.4.3: the variable is true only as `true` (in any case) or `1`, and set to
    // anything else, the empty string included, it is false whatever `config.toml` says.
    for (const [value, enabled] of [
      ['TRUE', true],
      ['1', true],
      ['yes', false],
      ['on', false],
      ['', false],
    ] as const) {
      assert.deepEqual(
        await choice(
          { [`${POETRY}/config.toml`]: '[keyring]\nenabled = true\n' },
          { POETRY_KEYRING_ENABLED: value },
        ),
        { poetry: enabled, uv: 'disabled' },
        `POETRY_KEYRING_ENABLED=${value}`,
      );
    }

    assert.deepEqual(await choice({ [`${POETRY}/config.toml`]: 'keyring = "yes"\n[[' }), {
      poetry: true,
      uv: 'disabled',
    });
  });

  it('looks for Poetry’s own files where Poetry keeps them, and never in a workspace', async () => {
    const opened = async (
      platform: NodeJS.Platform,
      env: Readonly<Record<string, string>>,
    ): Promise<string[]> => {
      const given = sources({}, env, platform);

      await readUserConfiguration({
        ...given,
        optional: { keyring: true, namedCredentials: true },
      });
      return [...new Set(given.read.filter((file) => /pypoetry|own-poetry/u.test(file)))].sort();
    };

    assert.deepEqual(await opened('linux', {}), [`${POETRY}/auth.toml`, `${POETRY}/config.toml`]);
    assert.deepEqual(await opened('linux', { XDG_CONFIG_HOME: '/xdg' }), [
      '/xdg/pypoetry/auth.toml',
      '/xdg/pypoetry/config.toml',
    ]);
    assert.deepEqual(await opened('darwin', {}), [
      '/home/me/Library/Application Support/pypoetry/auth.toml',
      '/home/me/Library/Application Support/pypoetry/config.toml',
    ]);
    assert.deepEqual(await opened('win32', { APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }), [
      'C:\\Users\\me\\AppData\\Roaming\\pypoetry\\auth.toml',
      'C:\\Users\\me\\AppData\\Roaming\\pypoetry\\config.toml',
    ]);
    assert.deepEqual(await opened('win32', {}), []);
    assert.deepEqual(await opened('linux', { POETRY_CONFIG_DIR: '/etc/own-poetry' }), [
      '/etc/own-poetry/auth.toml',
      '/etc/own-poetry/config.toml',
    ]);
    // A folder that is not absolute would be looked for wherever the host runs: a workspace.
    assert.deepEqual(await opened('linux', { POETRY_CONFIG_DIR: 'own-poetry' }), []);
    assert.deepEqual(await opened('linux', { XDG_CONFIG_HOME: 'xdg' }), []);
  });

  it('reads the entries of auth.toml, the environment before them, and prints neither', async () => {
    const user = await readUserConfiguration({
      ...sources(
        {
          [`${POETRY}/auth.toml`]: [
            '[http-basic.corp]',
            'username = "file-user"',
            'password = "file-PLANTED-pw"',
            '[http-basic."other.index"]',
            'username = "o"',
            'password = "file-PLANTED-pw"',
            '[http-basic.empty]',
            '[http-basic."not a name"]',
            'username = "x"',
            '[pypi-token.pypi]',
            'token = "file-PLANTED-pw"',
          ].join('\n'),
        },
        {
          POETRY_HTTP_BASIC_CORP_PASSWORD: 'env-PLANTED-pw',
          POETRY_HTTP_BASIC_CORP_USERNAME: 'env-user',
          UV_INDEX_MINE_PASSWORD: 'env-PLANTED-pw',
        },
      ),
      optional: { namedCredentials: true },
    });

    assert.deepEqual(user.namedCredentials, ['poetry:CORP', 'poetry:OTHER.INDEX', 'uv:MINE']);
    assert.deepEqual(user.named?.of('poetry', 'corp'), {
      password: 'env-PLANTED-pw',
      username: 'env-user',
    });
    assert.deepEqual(user.named?.of('poetry', 'other.index'), {
      password: 'file-PLANTED-pw',
      username: 'o',
    });
    assert.deepEqual(user.named?.of('uv', 'mine'), { password: 'env-PLANTED-pw', username: '' });
    // Poetry's file is Poetry's, a publishing token is not a credential for an index, and a
    // name the file does not hold has none.
    assert.equal(user.named?.of('uv', 'other.index'), undefined);
    assert.equal(user.named?.of('poetry', 'pypi'), undefined);
    assert.equal(user.named?.of('poetry', 'empty'), undefined);
    assert.equal(user.named?.of('poetry', '__proto__'), undefined);
    assert.doesNotMatch(
      `${JSON.stringify(user)} ${String(user.named)} ${inspect(user, { depth: 9 })}`,
      /PLANTED/u,
    );
  });

  it('spells each tool’s variable as that tool does, so a name with a dot is Poetry’s own', async () => {
    // Poetry 2.4.3 replaces only `-` and keeps a `.`; uv replaces every other character with `_`.
    const user = await readUserConfiguration({
      ...sources(
        {},
        {
          'POETRY_HTTP_BASIC_A.B_PASSWORD': 'dot-PLANTED-pw',
          POETRY_HTTP_BASIC_C_D_PASSWORD: 'underscore-PLANTED-pw',
          POETRY_HTTP_BASIC_MY_REPO_PASSWORD: 'dash-PLANTED-pw',
          UV_INDEX_A_B_PASSWORD: 'uv-PLANTED-pw',
        },
      ),
      optional: { namedCredentials: true },
    });

    assert.deepEqual(user.namedCredentials, [
      'poetry:A.B',
      'poetry:C_D',
      'poetry:MY_REPO',
      'uv:A_B',
    ]);
    assert.equal(user.named?.of('poetry', 'a.b')?.password, 'dot-PLANTED-pw');
    assert.equal(user.named?.of('poetry', 'my-repo')?.password, 'dash-PLANTED-pw');
    // Poetry 2.4.3 does not read `C_D` for `c.d`, so neither does the view.
    assert.equal(user.named?.of('poetry', 'c.d'), undefined);
    assert.equal(user.named?.of('uv', 'a.b')?.password, 'uv-PLANTED-pw');
    assert.equal(variableName('poetry', 'My-repo.x'), 'MY_REPO.X');
    assert.equal(variableName('uv', 'My-repo.x'), 'MY_REPO_X');
  });

  it('reads an auth.toml that is not TOML, or is huge, as holding nothing', async () => {
    for (const text of [
      '[http-basic.corp\nusername = "PLANTED"',
      `x = "${'y'.repeat(2_000_000)}"`,
    ]) {
      const user = await readUserConfiguration({
        ...sources({ [`${POETRY}/auth.toml`]: text }),
        optional: { namedCredentials: true },
      });

      assert.deepEqual(user.namedCredentials, []);
      assert.equal(user.named?.of('poetry', 'corp'), undefined);
    }
  });
});

describe("the repositories the user's own Poetry configuration names", () => {
  it('reads config.toml’s repositories and POETRY_REPOSITORIES_<NAME>_URL, whatever the settings say', async () => {
    const { poetryRepositories } = await readUserConfiguration(
      sources(
        {
          '/home/me/.config/pypoetry/config.toml':
            '[repositories.corp]\nurl = "https://corp.example.test/team/repo.git"\n[repositories.odd]\nname = "no url"\n',
        },
        { POETRY_REPOSITORIES_MY_REPO_URL: 'https://mine.example.test/simple/' },
      ),
    );

    assert.deepEqual(poetryRepositories, [
      { address: 'https://mine.example.test/simple/', name: 'my-repo' },
      { address: 'https://corp.example.test/team/repo.git', name: 'corp' },
    ]);
  });

  it('is nothing when there are none', async () => {
    assert.equal((await readUserConfiguration(sources({}))).poetryRepositories, undefined);
  });
});
