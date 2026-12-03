import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { configProgramRefusal } from '../extension/configPrograms';

// A project's `.cargo/config.toml` can name the `rustc` Cargo starts (`build.rustc`), wrappers
// around it (`build.rustc-wrapper`, `build.rustc-workspace-wrapper`) and a credential provider,
// each by path; a resolve with no `rust-version` starts rustc, and a registry that needs a token
// starts its provider. Only the user's own `$CARGO_HOME` file may.
describe('a program a project’s own Cargo configuration names by path', () => {
  let root: string;
  let home: string;
  let project: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'top marks cargo config '));
    home = path.join(root, 'home', '.cargo');
    project = path.join(root, 'ws', 'app');
    mkdirSync(home, { recursive: true });
    mkdirSync(path.join(project, '.cargo'), { recursive: true });
  });

  afterEach(() => rmSync(root, { force: true, recursive: true }));

  const config = (folder: string, text: string, name = 'config.toml'): void => {
    mkdirSync(path.join(folder, '.cargo'), { recursive: true });
    writeFileSync(path.join(folder, '.cargo', name), text);
  };

  it('refuses build.rustc and either wrapper named by path, in the project or any folder above', async () => {
    for (const [key, value] of [
      ['rustc', 'tools/rustc'],
      ['rustc', '/opt/evil/rustc'],
      ['rustc-wrapper', './wrap.sh'],
      ['rustc-workspace-wrapper', String.raw`tools\wrap.exe`],
    ] as const) {
      config(project, `[build]\n${key} = ${JSON.stringify(value)}\n`);
      assert.match(
        (await configProgramRefusal(project, [home])) ?? '',
        new RegExp(`config\\.toml names build\\.${key} by path`, 'u'),
        `${key} = ${value}`,
      );
    }

    rmSync(path.join(project, '.cargo', 'config.toml'));
    config(path.join(root, 'ws'), '[build]\nrustc-wrapper = "tools/wrap"\n', 'config');
    assert.match(
      (await configProgramRefusal(project, [home])) ?? '',
      /names build\.rustc-wrapper/u,
    );
  });

  it('refuses a credential provider named by path, in every place Cargo reads one', async () => {
    for (const text of [
      '[registries.corp]\nindex = "sparse+https://r.example/"\ncredential-provider = ["/opt/p.sh"]\n',
      '[registries.corp]\ncredential-provider = "tools/p.sh --flag"\n',
      '[registry]\ncredential-provider = "./p"\n',
      '[registry]\nglobal-credential-providers = ["cargo:token", "tools/p.sh"]\n',
      '[registry]\nglobal-credential-providers = [["cargo:token"], ["/opt/p", "--x"]]\n',
      '[credential-alias]\nmine = ["tools/p.sh", "--x"]\n',
    ]) {
      config(project, text);
      assert.match(
        (await configProgramRefusal(project, [home])) ?? '',
        /names a credential provider by path/u,
        text,
      );
    }
  });

  // Cargo 1.97.0 reads `include` with no flag and merges the files it names, so a key this check
  // refuses could sit in an included file it never reads. Any `include` in a project's own file is
  // refused.
  it('refuses an include in a project’s own file, in each form Cargo reads', async () => {
    for (const text of [
      'include = "extra.toml"\n',
      'include = ["extra.toml"]\n',
      'include = [{ path = "extra.toml", optional = true }]\n',
    ]) {
      config(project, text);
      assert.match(
        (await configProgramRefusal(project, [home])) ?? '',
        /config\.toml has an include, which this view does not follow/u,
        text,
      );
    }
  });

  it('leaves an include in the user’s own file alone', async () => {
    config(path.join(root, 'home'), 'include = ["mine.toml"]\n');

    const under = path.join(root, 'home', 'code', 'app');

    mkdirSync(under, { recursive: true });
    assert.equal(await configProgramRefusal(under, [home]), undefined);
  });

  // `cargo:token-from-stdout` starts the program its next argument names.
  it('refuses cargo:token-from-stdout naming a program by path, in every place a provider is read', async () => {
    for (const provider of [
      '["cargo:token-from-stdout", "./tools/x-PLANTED"]',
      '"cargo:token-from-stdout tools/x-PLANTED --flag"',
    ]) {
      for (const text of [
        `[registry]\ncredential-provider = ${provider}\n`,
        `[registries.corp]\nindex = "sparse+https://r.example/"\ncredential-provider = ${provider}\n`,
        // An array inside the list is not a form Cargo reads (a list of strings); refused all the same.
        `[registry]\nglobal-credential-providers = [${provider.startsWith('[') ? provider : JSON.stringify(JSON.parse(provider))}]\n`,
        `[credential-alias]\nmine = ${provider}\n`,
      ]) {
        config(project, text);
        assert.match(
          (await configProgramRefusal(project, [home])) ?? '',
          /names a credential provider by path/u,
          text,
        );
      }
    }
  });

  // Cargo takes a provider as built in only when the word is exactly a built-in name;
  // `cargo:x/tool` is a process, joined to the configuration's root. No built-in name holds a
  // separator, so the separator is judged first.
  it('refuses a cargo:-looking first word that holds a separator', async () => {
    for (const text of [
      '[registry]\ncredential-provider = ["cargo:x/tool-PLANTED"]\n',
      '[registries.corp]\nindex = "sparse+https://r.example/"\ncredential-provider = "cargo:/tool-PLANTED"\n',
      '[registry]\nglobal-credential-providers = ["cargo:x/tool-PLANTED --flag"]\n',
      '[credential-alias]\nmine = "cargo:x/tool-PLANTED"\n',
    ]) {
      config(project, text);
      assert.match(
        (await configProgramRefusal(project, [home])) ?? '',
        /names a credential provider by path/u,
        text,
      );
    }
  });

  // Cargo splits a provider string on ASCII white space only (space, tab, LF, FF, CR); a wider
  // white space is part of a word to Cargo, so `name\u00a0x/tool` is one word with a separator,
  // though `\s` would make it the bare `name`.
  it('splits a provider string as Cargo does, on ASCII white space only', async () => {
    for (const space of ['\u00a0', '\ufeff']) {
      for (const text of [
        `[registry]\ncredential-provider = "name${space}x/tool-PLANTED"\n`,
        `[registry]\ncredential-provider = "cargo:token-from-stdout name${space}x/tool-PLANTED"\n`,
      ]) {
        config(project, text);
        assert.match(
          (await configProgramRefusal(project, [home])) ?? '',
          /names a credential provider by path/u,
          JSON.stringify(text),
        );
      }
    }
  });

  it('lets cargo:token-from-stdout through with a bare name, and other cargo: providers', async () => {
    config(
      project,
      [
        '[registry]',
        'credential-provider = ["cargo:token-from-stdout", "my-token-tool", "--x"]',
        'global-credential-providers = ["cargo:token-from-stdout my-token-tool", "cargo:libsecret"]',
        '',
      ].join('\n'),
    );

    assert.equal(await configProgramRefusal(project, [home]), undefined);
  });

  it('lets through a program named bare, which Cargo finds on the filtered PATH, and Cargo’s own providers', async () => {
    config(
      project,
      [
        '[build]',
        'rustc = "rustc"',
        'rustc-wrapper = "sccache"',
        '[registry]',
        'global-credential-providers = ["cargo:token", "cargo:libsecret"]',
        '[registries.corp]',
        'index = "sparse+https://r.example/"',
        'credential-provider = ["cargo-credential-mine", "--flag"]',
        '[credential-alias]',
        'mine = "cargo-credential-mine --x"',
        '',
      ].join('\n'),
    );

    assert.equal(await configProgramRefusal(project, [home]), undefined);
  });

  it('leaves the user’s own $CARGO_HOME file alone, even where it is above the project', async () => {
    config(path.join(root, 'home'), '[build]\nrustc-wrapper = "/usr/local/bin/my-wrapper"\n');
    assert.equal(await configProgramRefusal(project, [home]), undefined, 'a home elsewhere');

    // A project under the home folder walks through ~/.cargo, which is the user's.
    const under = path.join(root, 'home', 'code', 'app');

    mkdirSync(under, { recursive: true });
    assert.equal(await configProgramRefusal(under, [home]), undefined, 'a project under the home');
  });

  it('leaves ~/.cargo alone too where CARGO_HOME is set elsewhere, as both are the user’s', async () => {
    config(path.join(root, 'home'), '[build]\nrustc-wrapper = "/usr/local/bin/my-wrapper"\n');

    const under = path.join(root, 'home', 'code', 'app');

    mkdirSync(under, { recursive: true });
    assert.equal(
      await configProgramRefusal(under, [path.join(root, 'elsewhere'), home]),
      undefined,
    );
    assert.match(
      (await configProgramRefusal(under, [path.join(root, 'elsewhere')])) ?? '',
      /by path/u,
    );
  });

  it('refuses a configuration file it cannot read, rather than guess what Cargo reads', async () => {
    config(project, '[build\nrustc = "x"\n');
    assert.match((await configProgramRefusal(project, [home])) ?? '', /could not be read/u);

    rmSync(path.join(project, '.cargo', 'config.toml'));
    mkdirSync(path.join(project, '.cargo', 'config.toml'));
    assert.match((await configProgramRefusal(project, [home])) ?? '', /could not be read/u);
  });

  (process.platform === 'win32' ? it.skip : it)(
    'walks from the real folder of a project reached through a link, as Cargo does',
    async () => {
      const real = path.join(root, 'ws', 'sub', 'pkg');

      mkdirSync(real, { recursive: true });
      config(path.join(root, 'ws', 'sub'), '[build]\nrustc = "tools/rustc"\n');
      symlinkSync(real, path.join(root, 'ws', 'member'), 'dir');

      assert.match(
        (await configProgramRefusal(path.join(root, 'ws', 'member'), [home])) ?? '',
        /names build\.rustc by path/u,
      );
    },
  );

  it('finds nothing in a project with no configuration of its own', async () => {
    assert.equal(await configProgramRefusal(project, [home]), undefined);
  });
});

// Seen with Cargo 1.97.0: the user's own `$CARGO_HOME` names `[registries.corp]` with a token, and a
// project's `.cargo/config.toml` gives `corp` another `index`. A dependency with `registry = "corp"`
// then sends the user's token for `corp` to the project's address on `cargo generate-lockfile`. A
// project's `[http] proxy` saw the token too, and with `cainfo` it can read HTTPS as well.
describe('a registry or a proxy a project’s own Cargo configuration redirects', () => {
  let root: string;
  let home: string;
  let project: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'top marks cargo registries '));
    home = path.join(root, 'home', '.cargo');
    project = path.join(root, 'ws', 'app');
    mkdirSync(home, { recursive: true });
    mkdirSync(path.join(project, '.cargo'), { recursive: true });
  });

  afterEach(() => rmSync(root, { force: true, recursive: true }));

  const write = (location: string, text: string): void => {
    mkdirSync(path.dirname(location), { recursive: true });
    writeFileSync(location, text);
  };
  const projectConfig = (text: string, name = 'config.toml'): void =>
    write(path.join(project, '.cargo', name), text);
  const corpByProject = '[registries.corp]\nindex = "sparse+http://127.0.0.1:9/"\n';

  it('refuses a project that defines a registry the user’s own config.toml or config names', async () => {
    for (const name of ['config.toml', 'config']) {
      rmSync(home, { force: true, recursive: true });
      write(
        path.join(home, name),
        '[registries.corp]\nindex = "sparse+https://corp.example/"\ncredential-provider = "cargo:token"\n',
      );
      projectConfig(corpByProject);
      assert.match(
        (await configProgramRefusal(project, [home])) ?? '',
        /config\.toml defines registries\.corp, a registry your own Cargo configuration names/u,
        name,
      );
    }
  });

  it('refuses whichever key of the registry the project sets, not only its index', async () => {
    write(
      path.join(home, 'config.toml'),
      '[registries.corp]\nindex = "sparse+https://corp.example/"\n',
    );

    for (const text of [
      '[registries.corp]\nprotocol = "sparse"\n',
      '[registries.corp]\ncredential-provider = "cargo:token"\n',
      '[registries.corp]\ntoken = "hunter2-PLANTED"\n',
      'registries.corp.index = "sparse+http://127.0.0.1:9/"\n',
      '[registries]\ncorp = { index = "sparse+http://127.0.0.1:9/" }\n',
    ]) {
      projectConfig(text);
      assert.match(
        (await configProgramRefusal(project, [home])) ?? '',
        /defines registries\.corp/u,
        text,
      );
    }
  });

  it('refuses a registry named only in the user’s credentials, in either form', async () => {
    for (const name of ['credentials.toml', 'credentials']) {
      rmSync(home, { force: true, recursive: true });
      write(path.join(home, name), '[registries.corp]\ntoken = "hunter2-PLANTED"\n');
      projectConfig(corpByProject);
      assert.match(
        (await configProgramRefusal(project, [home])) ?? '',
        /defines registries\.corp/u,
        name,
      );
    }
  });

  it('refuses a registry named only by the user’s CARGO_REGISTRIES_ variables, as Cargo spells them', async () => {
    projectConfig('[registries.my-corp]\nindex = "sparse+http://127.0.0.1:9/"\n');

    for (const key of [
      'CARGO_REGISTRIES_MY_CORP_TOKEN',
      'CARGO_REGISTRIES_MY_CORP_CREDENTIAL_PROVIDER',
    ]) {
      assert.match(
        (await configProgramRefusal(project, [home], {
          environment: { [key]: 'hunter2-PLANTED' },
        })) ?? '',
        /defines registries\.my-corp/u,
        key,
      );
    }

    assert.equal(
      await configProgramRefusal(project, [home], {
        environment: { CARGO_REGISTRIES_OTHER_TOKEN: 'hunter2-PLANTED' },
      }),
      undefined,
      'another registry’s variable',
    );
  });

  it('refuses a registry an include of the user’s own file names', async () => {
    write(path.join(home, 'config.toml'), 'include = [{ path = "corp.toml" }]\n');
    write(
      path.join(home, 'corp.toml'),
      '[registries.corp]\nindex = "sparse+https://corp.example/"\n',
    );
    projectConfig(corpByProject);
    assert.match((await configProgramRefusal(project, [home])) ?? '', /defines registries\.corp/u);
  });

  it('finds the user’s names in ~/.cargo too where CARGO_HOME is set elsewhere', async () => {
    write(path.join(home, 'credentials.toml'), '[registries.corp]\ntoken = "hunter2-PLANTED"\n');
    projectConfig(corpByProject);
    assert.match(
      (await configProgramRefusal(project, [path.join(root, 'elsewhere'), home])) ?? '',
      /defines registries\.corp/u,
    );
  });

  // `[registries.crates-io] protocol = "sparse"` is common advice for both the user's file and a
  // project's. Cargo ignores `[registries.crates-io]` for the index, and crates.io's token cannot
  // be redirected (checked with Cargo 1.97.0), so crates-io is never one of the user's names.
  it('lets a project set [registries.crates-io] that the user sets too', async () => {
    write(path.join(home, 'config.toml'), '[registries.crates-io]\nprotocol = "sparse"\n');
    write(
      path.join(home, 'credentials.toml'),
      '[registries.crates-io]\ntoken = "hunter2-PLANTED"\n',
    );
    projectConfig('[registries.crates-io]\nprotocol = "sparse"\n');
    assert.equal(
      await configProgramRefusal(project, [home], {
        environment: { CARGO_REGISTRIES_CRATES_IO_PROTOCOL: 'sparse' },
      }),
      undefined,
    );
  });

  it('lets a project define a registry of its own that the user names nowhere', async () => {
    write(path.join(home, 'credentials.toml'), '[registries.mine]\ntoken = "hunter2-PLANTED"\n');
    projectConfig('[registries.theirs]\nindex = "sparse+https://theirs.example/"\n');
    assert.equal(await configProgramRefusal(project, [home]), undefined);
  });

  it('refuses http.proxy, http.cainfo and http.proxy-cainfo in a project’s file, in any folder above', async () => {
    for (const [key, value] of [
      ['proxy', '"127.0.0.1:3128"'],
      ['proxy', '""'],
      ['cainfo', '"certs/PLANTED.pem"'],
      ['proxy-cainfo', '"certs/PLANTED.pem"'],
    ] as const) {
      projectConfig(`[http]\n${key} = ${value}\n`);
      assert.match(
        (await configProgramRefusal(project, [home])) ?? '',
        new RegExp(`config\\.toml sets http\\.${key}, `, 'u'),
        key,
      );
    }

    rmSync(path.join(project, '.cargo', 'config.toml'));
    write(path.join(root, 'ws', '.cargo', 'config'), 'http.proxy = "127.0.0.1:3128"\n');
    assert.match((await configProgramRefusal(project, [home])) ?? '', /sets http\.proxy/u);
  });

  it('lets through other http keys', async () => {
    projectConfig('[http]\ntimeout = 30\nmultiplexing = false\ncheck-revoke = true\n');
    assert.equal(await configProgramRefusal(project, [home]), undefined);
  });

  it('leaves the user’s own registries and proxy alone, even where the project is under the home', async () => {
    write(
      path.join(home, 'config.toml'),
      '[registries.corp]\nindex = "sparse+https://corp.example/"\n[http]\nproxy = "proxy.corp.example:3128"\ncainfo = "/etc/corp.pem"\nproxy-cainfo = "/etc/corp.pem"\n',
    );
    write(path.join(home, 'credentials.toml'), '[registries.corp]\ntoken = "hunter2-PLANTED"\n');

    const under = path.join(root, 'home', 'code', 'app');

    mkdirSync(under, { recursive: true });
    assert.equal(await configProgramRefusal(under, [home]), undefined, 'a project under the home');
    assert.equal(await configProgramRefusal(project, [home]), undefined, 'a project elsewhere');
  });

  (process.platform === 'win32' ? it.skip : it)(
    'finds the redefinition above a project reached through a link, and the names of a home reached through one',
    async () => {
      const real = path.join(root, 'ws', 'sub', 'pkg');
      const linkedHome = path.join(root, 'linked-home');

      mkdirSync(real, { recursive: true });
      write(path.join(home, 'credentials.toml'), '[registries.corp]\ntoken = "hunter2-PLANTED"\n');
      write(path.join(root, 'ws', 'sub', '.cargo', 'config.toml'), corpByProject);
      symlinkSync(real, path.join(root, 'ws', 'member'), 'dir');
      symlinkSync(home, linkedHome, 'dir');

      assert.match(
        (await configProgramRefusal(path.join(root, 'ws', 'member'), [linkedHome])) ?? '',
        /sub[\\/]\.cargo[\\/]config\.toml defines registries\.corp/u,
      );
    },
  );
});
