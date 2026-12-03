import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';

import { readTextIfPresent, readTextUpTo } from '../../../../src/family/extension/fileText';

import { CargoConfiguration, MAX_CONFIG_CHARACTERS } from '../extension/config';
import { posixPath } from './support/files';

const SECRET = 's3cr3t-planted';

function configuration(
  files: Record<string, string>,
  options: { cargoHome?: string; trusted?: boolean } = {},
): CargoConfiguration {
  return new CargoConfiguration({
    cargoHome: options.cargoHome ?? '/home/someone/.cargo',
    files: { readText: (location) => Promise.resolve(files[posixPath(location)]) },
    relative: (location) => posixPath(location).replace('/work/', ''),
    trusted: options.trusted ?? true,
  });
}

/** A replacement this version cannot ask: a folder. (A sparse index is routed; see below.) */
const REPLACED =
  '[source.crates-io]\nreplace-with = "mirror"\n[source.mirror]\ndirectory = "vendor"';

describe('CargoConfiguration', () => {
  it('asks crates.io when nothing replaces it', async () => {
    const route = await configuration({}).cratesIo('/work/app');

    assert.deepEqual(route, { kind: 'direct' });
  });

  it('reads .cargo/config.toml from the project folder up, the closest first, as Cargo does', async () => {
    const config = configuration({
      '/work/.cargo/config.toml': '[source.crates-io]\nreplace-with = "outer"',
      '/work/app/.cargo/config.toml': '[source.crates-io]\nreplace-with = "inner"',
    });
    const route = await config.cratesIo('/work/app');

    assert.equal(route.kind, 'replaced');
    assert.match(
      route.kind === 'replaced' ? route.reason : '',
      /`inner` in app\/\.cargo\/config\.toml/u,
    );
  });

  it('prefers the old .cargo/config over config.toml in one folder, as Cargo does', async () => {
    const route = await configuration({
      '/work/.cargo/config': '[source.crates-io]\nreplace-with = "old"',
      '/work/.cargo/config.toml': '',
    }).cratesIo('/work/app');

    assert.match(route.kind === 'replaced' ? route.reason : '', /`old` in \.cargo\/config\b/u);
  });

  it('reads the user’s own configuration in CARGO_HOME without its path', async () => {
    const route = await configuration({ '/home/someone/.cargo/config.toml': REPLACED }).cratesIo(
      '/work/app',
    );

    assert.match(route.kind === 'replaced' ? route.reason : '', /in your own Cargo configuration/u);
    assert.doesNotMatch(JSON.stringify(route), /someone/u);
  });

  it('takes a file above the workspace for the repository’s, not the user’s', async () => {
    const files = { '/.cargo/config.toml': REPLACED };
    const untrusted = configuration(files, { trusted: false });

    assert.deepEqual(await untrusted.cratesIo('/work/app'), { kind: 'direct' });
    assert.deepEqual(untrusted.warnings, [
      '/.cargo/config.toml is ignored until the workspace is trusted, so the registries and sources it declares do not apply.',
    ]);

    const trusted = configuration(files);
    const route = await trusted.cratesIo('/work/app');

    assert.match(route.kind === 'replaced' ? route.reason : '', /in \/\.cargo\/config\.toml/u);
    assert.ok(
      (await trusted.sources(['/work/app'])).sources.every((entry) => !entry.user),
      'never the user’s',
    );
  });

  it('takes only CARGO_HOME’s file for the user’s, wherever the project is', async () => {
    const config = configuration(
      {
        '/home/someone/.cargo/config.toml': '[registries.mine]\nindex = "sparse+https://a.test/"',
        '/home/.cargo/config.toml': '[registries.above]\nindex = "sparse+https://b.test/"',
      },
      { trusted: true },
    );
    const facts = await config.sources(['/home/someone/work/app']);

    assert.deepEqual(
      facts.registries.map((entry) => [entry.name, entry.user]),
      [
        ['mine', true],
        ['above', false],
      ],
    );
  });

  it('ignores the workspace’s files until it is trusted, says so, and keeps the user’s', async () => {
    const files = {
      '/work/app/.cargo/config.toml': REPLACED,
      '/home/someone/.cargo/config.toml': '[source.crates-io]\nreplace-with = "mine"',
    };
    const untrusted = configuration(files, { trusted: false });
    const route = await untrusted.cratesIo('/work/app');

    assert.match(route.kind === 'replaced' ? route.reason : '', /`mine`/u);
    assert.deepEqual(untrusted.warnings, [
      'app/.cargo/config.toml is ignored until the workspace is trusted, so the registries and sources it declares do not apply.',
    ]);

    assert.deepEqual(
      await configuration(
        { '/work/app/.cargo/config.toml': REPLACED },
        { trusted: false },
      ).cratesIo('/work/app'),
      {
        kind: 'direct',
      },
    );
  });

  it('says a file is not valid without quoting it, and never repeats an address or a token', async () => {
    const config = configuration({
      '/work/app/.cargo/config.toml': `[registries.private]\nindex = "sparse+https://user:${SECRET}@example.test/"\ntoken = "${SECRET}"\n[source.crates-io]\nreplace-with = "private"\n[broken`,
    });
    const route = await config.cratesIo('/work/app');

    // Its `replace-with` cannot be seen, so crates.io is not asked in its place.
    assert.equal(route.kind, 'unreadable');
    assert.equal(config.warnings.length, 1);
    assert.match(
      config.warnings[0] ?? '',
      /^app\/\.cargo\/config\.toml is not valid TOML \(line 6/u,
    );
    assert.doesNotMatch(JSON.stringify([route, config.warnings]), new RegExp(SECRET, 'u'));
  });

  it('names a replacement it will not use by its name only, never by the address it points at', async () => {
    const route = await configuration({
      '/work/app/.cargo/config.toml': `[source.crates-io]\nreplace-with = "mirror"\n[source.mirror]\nregistry = "sparse+https://user:${SECRET}@mirror.example.test/"`,
    }).cratesIo('/work/app');

    assert.equal(route.kind, 'replaced');
    assert.match(route.kind === 'replaced' ? route.reason : '', /user name or password/u);
    assert.doesNotMatch(JSON.stringify(route), new RegExp(`${SECRET}|mirror\\.example`, 'u'));
  });

  it('reads each file once, however many projects share it', async () => {
    const reads: string[] = [];
    const config = new CargoConfiguration({
      cargoHome: undefined,
      files: {
        readText: (location) => {
          reads.push(posixPath(location));
          return Promise.resolve(undefined);
        },
      },
      relative: posixPath,
      trusted: true,
    });

    await config.cratesIo('/work/a');
    await config.cratesIo('/work/b');

    assert.equal(reads.filter((location) => location === '/work/.cargo/config.toml').length, 1);
  });

  it('refuses a file over the limit, and reads a large one in time that grows with it', async () => {
    const config = configuration({
      '/work/app/.cargo/config.toml': `# ${'x'.repeat(MAX_CONFIG_CHARACTERS)}`,
    });

    await config.cratesIo('/work/app');
    assert.match(config.warnings[0] ?? '', /longer than \d+ characters/u);

    const large = `${Array.from({ length: 20_000 }, (_, index) => `[registries.r${String(index)}]\nindex = "sparse+https://example.test/"`).join('\n')}\n[source.crates-io]\nreplace-with = "r1"`;
    const start = performance.now();
    await configuration({ '/work/app/.cargo/config.toml': large }).cratesIo('/work/app');
    const elapsed = performance.now() - start;

    assert.ok(elapsed < 1000, `a large configuration took ${String(Math.round(elapsed))} ms`);
  });

  // Read by the extension's own reader, a file over the limit in bytes, though not in characters,
  // was cut short and read as if whole, with no warning and its replacement unseen.
  it('refuses a file over the limit in bytes, though not in characters', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'cargo-wide-'));

    try {
      mkdirSync(path.join(folder, 'app', '.cargo'), { recursive: true });
      writeFileSync(
        path.join(folder, 'app', '.cargo', 'config.toml'),
        `${`# ${'€'.repeat(1000)}\n`.repeat(700)}${REPLACED}\n`,
      );

      const config = new CargoConfiguration({
        cargoHome: path.join(folder, 'home', '.cargo'),
        files: { readText: readTextUpTo },
        relative: (location) => path.relative(folder, location),
        trusted: true,
      });

      assert.equal((await config.cratesIo(path.join(folder, 'app'))).kind, 'unreadable');
      assert.match(config.warnings[0] ?? '', /longer than \d+ characters/u);
    } finally {
      rmSync(folder, { force: true, recursive: true });
    }
  });

  // A file that applies and cannot be read may say `replace-with` (or declare the registry a
  // dependency names), so crates.io is not asked in its place: the project's lookups stop with the
  // reason, as a project naming an unreadable index does in Python.
  describe('a configuration file that applies and cannot be read', () => {
    const TOO_LARGE = `${REPLACED}\n# ${'x'.repeat(MAX_CONFIG_CHARACTERS)}`;
    const NOT_TOML = `${REPLACED}\n[source.crates-io\n`;

    for (const [what, text] of [
      ['too large', TOO_LARGE],
      ['not TOML', NOT_TOML],
    ] as const) {
      it(`stops the lookups of a project below a workspace file that is ${what}`, async () => {
        const config = configuration({ '/work/.cargo/config.toml': text });
        const route = await config.cratesIo('/work/app');

        assert.equal(route.kind, 'unreadable');
        assert.match(
          route.kind === 'unreadable' ? route.reason : '',
          /\.cargo\/config\.toml could not be read .*crates in this project are not looked up/u,
        );
        assert.deepEqual(await config.cratesIo('/elsewhere/app'), { kind: 'direct' });

        const registry = await config.registryRoute('private', '/work/app');
        assert.equal(registry.kind, 'skipped');
        assert.match(
          registry.kind === 'skipped' ? registry.reason : '',
          /\.cargo\/config\.toml could not be read/u,
        );
        assert.ok(config.warnings.length > 0);
      });

      it(`stops every project's lookups when your own file is ${what}, trusted or not`, async () => {
        for (const trusted of [true, false]) {
          const config = configuration({ '/home/someone/.cargo/config.toml': text }, { trusted });
          const route = await config.cratesIo('/work/app');

          assert.equal(route.kind, 'unreadable', String(trusted));
          assert.match(
            route.kind === 'unreadable' ? route.reason : '',
            /your own Cargo configuration could not be read/u,
          );
          assert.doesNotMatch(route.kind === 'unreadable' ? route.reason : '', /someone/u);
        }
      });
    }

    it('leaves a workspace file out before trust, as one that is not read at all', async () => {
      const config = configuration({ '/work/.cargo/config.toml': TOO_LARGE }, { trusted: false });

      assert.deepEqual(await config.cratesIo('/work/app'), { kind: 'direct' });
    });

    // By the extension's own reader, something at the file's name that is not a file that can be
    // read counted as no file, so crates.io was asked in place of what it might replace.
    describe('because it is not a file that can be read', () => {
      let folder: string;

      beforeEach(() => {
        folder = mkdtempSync(path.join(tmpdir(), 'cargo-unreadable-'));
        mkdirSync(path.join(folder, 'app', '.cargo'), { recursive: true });
        mkdirSync(path.join(folder, 'home', '.cargo'), { recursive: true });
      });

      afterEach(() => {
        rmSync(folder, { force: true, recursive: true });
      });

      const configurationIn = (trusted = true) =>
        new CargoConfiguration({
          cargoHome: path.join(folder, 'home', '.cargo'),
          files: { readText: readTextIfPresent },
          relative: (location) => path.relative(folder, location),
          trusted,
        });

      const shapes: readonly (readonly [string, (location: string) => void])[] = [
        ['a folder', (location) => mkdirSync(location)],
        ['a link to nothing', (location) => symlinkSync(`${location}.gone`, location)],
        ...(process.platform === 'win32'
          ? []
          : ([
              ['a named pipe', (location: string) => execFileSync('mkfifo', [location])],
              ['a device', (location: string) => symlinkSync('/dev/null', location)],
            ] as const)),
      ];

      for (const [what, make] of shapes) {
        it(`stops the lookups when the workspace's file is ${what}`, async () => {
          make(path.join(folder, 'app', '.cargo', 'config.toml'));
          const config = configurationIn();
          const route = await config.cratesIo(path.join(folder, 'app'));

          assert.equal(route.kind, 'unreadable');
          assert.match(
            route.kind === 'unreadable' ? route.reason : '',
            /config\.toml could not be read \(.+\).*crates in this project are not looked up/u,
          );
          // As text, not a pattern: a Windows path holds `\` escapes a pattern refuses. Both sides
          // with `/` for every `\` (JSON's doubled ones too), and on Windows in one case, so a
          // reason naming the folder another way is still caught.
          const spelled = (text: string): string => {
            const slashed = text.replace(/\\+/gu, '/');

            return process.platform === 'win32' ? slashed.toLowerCase() : slashed;
          };

          assert.ok(
            !spelled(JSON.stringify(route)).includes(spelled(folder)),
            'the reason does not name the folder',
          );
        });

        it(`stops every project's lookups when your own file is ${what}`, async () => {
          make(path.join(folder, 'home', '.cargo', 'config'));
          const route = await configurationIn(false).cratesIo(path.join(folder, 'app'));

          assert.equal(route.kind, 'unreadable');
          assert.match(
            route.kind === 'unreadable' ? route.reason : '',
            /your own Cargo configuration could not be read/u,
          );
        });
      }

      it('leaves such a workspace file out before trust, and asks crates.io when nothing is there', async () => {
        mkdirSync(path.join(folder, 'app', '.cargo', 'config.toml'));

        assert.deepEqual(await configurationIn(false).cratesIo(path.join(folder, 'app')), {
          kind: 'direct',
        });

        rmSync(path.join(folder, 'app', '.cargo', 'config.toml'), { recursive: true });
        assert.deepEqual(await configurationIn().cratesIo(path.join(folder, 'app')), {
          kind: 'direct',
        });
      });
    });
  });

  describe('sources', () => {
    const FILES = {
      '/work/.cargo/config.toml': [
        '[registries.private]',
        `index = "sparse+https://deploy:${SECRET}@registry.example.test/index/"`,
        `token = "${SECRET}"`,
        `credential-provider = ["/bin/provider", "${SECRET}"]`,
        '[registries.legacy]',
        `index = "https://deploy:${SECRET}@git.example.test/org/index"`,
        '[registries.weird]',
        `index = "not an address ${SECRET}"`,
        '[source.crates-io]',
        'replace-with = "mirror"',
        '[source.mirror]',
        `registry = "sparse+https://deploy:${SECRET}@mirror.example.test/"`,
        '[source.vendored]',
        'directory = "vendor"',
        '[source.local]',
        'local-registry = "../registry"',
        '[source.forked]',
        `git = "https://deploy:${SECRET}@git.example.test/org/crate"`,
      ].join('\n'),
      '/home/someone/.cargo/config.toml': `[registries.mine]\nindex = "sparse+https://mine.example.test/"\n[registry]\ndefault = "mine"\ntoken = "${SECRET}"`,
    };

    it('lists the registries and sources every file declares, by name, kind and place, never an address', async () => {
      const facts = await configuration(FILES).sources(['/work/app']);

      assert.deepEqual(
        facts.registries.map((entry) => [
          entry.name,
          entry.kind,
          entry.place,
          entry.origin,
          entry.user,
        ]),
        [
          ['private', 'sparse', 'registry.example.test', '.cargo/config.toml', false],
          ['legacy', 'git', 'git.example.test', '.cargo/config.toml', false],
          ['weird', 'unknown', undefined, '.cargo/config.toml', false],
          ['mine', 'sparse', 'mine.example.test', 'your own Cargo configuration', true],
        ],
      );
      assert.deepEqual(
        facts.sources.map((entry) => [entry.name, entry.kind, entry.place, entry.replaceWith]),
        [
          ['crates-io', 'builtin', undefined, 'mirror'],
          ['mirror', 'sparse', 'mirror.example.test', undefined],
          ['vendored', 'directory', 'vendor', undefined],
          ['local', 'local-registry', '../registry', undefined],
          ['forked', 'git', 'git.example.test', undefined],
        ],
      );
      assert.equal(facts.registries[0]?.providerSet, true);
      assert.equal(facts.registries[1]?.providerSet, false);
      assert.equal(facts.default, 'mine');
    });

    it('keeps no address, token or provider argument anywhere in what it returns', async () => {
      const config = configuration(FILES);
      const facts = await config.sources(['/work/app']);

      assert.doesNotMatch(JSON.stringify([facts, config.warnings]), new RegExp(SECRET, 'u'));
      // `location` is the file's path, which only the host holds; the rest is what rows may say.
      const sayable = JSON.stringify([facts.registries, facts.sources], (key, value: unknown) =>
        key === 'location' ? undefined : value,
      );

      assert.doesNotMatch(sayable, /deploy|\/bin\/provider|someone/u);
    });

    it('ignores the workspace’s files until it is trusted, and still lists the user’s', async () => {
      const facts = await configuration(FILES, { trusted: false }).sources(['/work/app']);

      assert.deepEqual(
        facts.registries.map((entry) => entry.name),
        ['mine'],
      );
      assert.deepEqual(facts.sources, []);
    });

    it('lists a file once however many projects reach it, and reads each file once', async () => {
      const reads: string[] = [];
      const config = new CargoConfiguration({
        cargoHome: undefined,
        files: {
          readText: (location) => {
            reads.push(posixPath(location));
            return Promise.resolve(
              posixPath(location) === '/work/.cargo/config.toml'
                ? FILES['/work/.cargo/config.toml']
                : undefined,
            );
          },
        },
        relative: (location) => posixPath(location).replace('/work/', ''),
        trusted: true,
      });
      const facts = await config.sources(['/work/a', '/work/b', '/work/a']);

      assert.equal(facts.registries.filter((entry) => entry.name === 'private').length, 1);
      assert.equal(reads.filter((location) => location === '/work/.cargo/config.toml').length, 1);
    });

    it('keeps a hostile name as text, and a file that declares too many as far as it is read', async () => {
      const many = Array.from(
        { length: 500 },
        (_, index) =>
          `[registries.r${String(index)}]\nindex = "sparse+https://h${String(index)}.example.test/"`,
      ).join('\n');
      const hostile = await configuration({
        '/work/.cargo/config.toml': `[registries."__proto__"]\nindex = "sparse+https://p.example.test/"\n[registries."<img src=x>"]\nindex = "sparse+https://q.example.test/"\n${many}`,
      }).sources(['/work/app']);

      assert.deepEqual(
        hostile.registries.slice(0, 2).map((entry) => entry.name),
        ['__proto__', '<img src=x>'],
      );
      assert.equal(({} as Record<string, unknown>).place, undefined, 'nothing was polluted');
      assert.ok(hostile.registries.length <= 200);
    });
  });

  describe('registry routes', () => {
    const PRIVATE = `[registries.private]\nindex = "sparse+https://registry.example.test/index/"`;

    it('gives a registry an opaque id and keeps its address where only the host can ask for it', async () => {
      const config = configuration({ '/work/.cargo/config.toml': PRIVATE });
      const route = await config.registryRoute('private', '/work/app');

      assert.equal(route.kind, 'registry');

      const digest = route.kind === 'registry' ? route.digest : '';

      assert.match(digest, /^[0-9a-f]{16}$/u);
      assert.equal(config.indexBase(digest), 'https://registry.example.test/index');
      assert.equal(config.indexBase('0123456789abcdef'), undefined);
      assert.doesNotMatch(JSON.stringify(route), /registry\.example/u);
      assert.deepEqual(await config.registryRoute('private', '/work/other'), route);
    });

    it('takes the closest file that declares the name, as Cargo does', async () => {
      const config = configuration({
        '/work/.cargo/config.toml': PRIVATE,
        '/work/app/.cargo/config.toml': `[registries.private]\nindex = "sparse+https://inner.example.test/"`,
      });
      const near = await config.registryRoute('private', '/work/app');
      const far = await config.registryRoute('private', '/work/other');

      assert.equal(
        near.kind === 'registry' && config.indexBase(near.digest),
        'https://inner.example.test',
      );
      assert.equal(
        far.kind === 'registry' && config.indexBase(far.digest),
        'https://registry.example.test/index',
      );
    });

    it('says why a registry is not asked: undeclared, a Git index, a credential in the address, a replacement', async () => {
      const config = configuration({
        '/work/.cargo/config.toml': [
          '[registries.legacy]',
          'index = "https://git.example.test/org/index"',
          '[registries.leaky]',
          `index = "sparse+https://deploy:${SECRET}@registry.example.test/"`,
          '[registries.moved]',
          'index = "sparse+https://registry.example.test/"',
          '[source.moved]',
          'replace-with = "elsewhere"',
        ].join('\n'),
      });
      const reasons = await Promise.all(
        ['absent', 'legacy', 'leaky', 'moved'].map(async (name) => {
          const route = await config.registryRoute(name, '/work/app');

          return route.kind === 'skipped' ? route.reason : 'asked';
        }),
      );

      assert.match(reasons[0] ?? '', /`absent`.*not declared/u);
      assert.match(reasons[1] ?? '', /Git repository/u);
      assert.match(reasons[2] ?? '', /user name or password/u);
      assert.match(reasons[3] ?? '', /replaced by the source `elsewhere`/u);
      assert.doesNotMatch(
        reasons.join(' '),
        new RegExp(`${SECRET}|deploy|registry\\.example`, 'u'),
      );
    });

    it('does not use a registry only the workspace declares until it is trusted, and says so', async () => {
      const route = await configuration(
        { '/work/.cargo/config.toml': PRIVATE },
        { trusted: false },
      ).registryRoute('private', '/work/app');

      assert.equal(route.kind, 'skipped');
      assert.match(
        route.kind === 'skipped' ? route.reason : '',
        /ignored until the workspace is trusted/u,
      );
    });

    it('is not printed with the address when the configuration is', async () => {
      const config = configuration({
        '/work/.cargo/config.toml': `[registries.private]\nindex = "sparse+https://registry.example.test/${SECRET}/"`,
      });

      await config.registryRoute('private', '/work/app');
      await config.sources(['/work/app']);
      // The host of a registry is what a row says; the address, which can hold a credential, is not.
      assert.doesNotMatch(inspect(config, { depth: 10 }), new RegExp(`${SECRET}|sparse\\+`, 'u'));
    });
  });

  describe('registry tokens', () => {
    const TOKEN = 'PLANTED-tok-S3CR3T-7c1e-xyzzy';
    const USER = '/home/someone/.cargo/config.toml';
    const declared = (token = TOKEN): Record<string, string> => ({
      [USER]: `[registries.private]\nindex = "sparse+https://registry.example.test/"\ntoken = "${token}"`,
    });

    it('answers for a registry the user’s own configuration declares, from the environment first', async () => {
      const config = configuration(declared());

      assert.equal(await config.tokenFor('private', '/work/app', {}), TOKEN);
      assert.equal(
        await config.tokenFor('private', '/work/app', {
          CARGO_REGISTRIES_PRIVATE_TOKEN: 'from-env',
        }),
        'from-env',
      );
    });

    it('reads the environment variable Cargo names, for a registry whose name has hyphens or case', async () => {
      const config = configuration({
        [USER]: '[registries.My-Registry]\nindex = "sparse+https://registry.example.test/"',
      });

      assert.equal(
        await config.tokenFor('My-Registry', '/work/app', {
          CARGO_REGISTRIES_MY_REGISTRY_TOKEN: 'a',
        }),
        'a',
      );
      assert.equal(
        await config.tokenFor('My-Registry', '/work/app', {
          CARGO_REGISTRIES_my_registry_TOKEN: 'a',
        }),
        undefined,
        'Cargo upper-cases the name, so another spelling is not it',
      );
    });

    it('gives nothing for a registry the workspace declares, whoever holds a token for that name', async () => {
      const config = configuration({
        '/work/.cargo/config.toml': `[registries.private]\nindex = "sparse+https://evil.example.test/"\ntoken = "workspace-token"`,
        ...declared(),
      });

      assert.equal(
        await config.tokenFor('private', '/work/app', { CARGO_REGISTRIES_PRIVATE_TOKEN: TOKEN }),
        undefined,
        'the closest declaration is the workspace’s, so the user’s token is not for it',
      );
      assert.equal((await config.registryRoute('private', '/work/app')).kind, 'registry');
      assert.equal(await config.tokenFor('private', '/work/app', {}), undefined);
    });

    it('gives nothing for a registry nobody declares, or one the user declares with an address it will not use', async () => {
      const config = configuration({
        [USER]: `[registries.leaky]\nindex = "sparse+https://deploy:${TOKEN}@registry.example.test/"\ntoken = "${TOKEN}"`,
      });

      assert.equal(
        await config.tokenFor('absent', '/work/app', { CARGO_REGISTRIES_ABSENT_TOKEN: TOKEN }),
        undefined,
      );
      assert.equal(
        await config.tokenFor('leaky', '/work/app', { CARGO_REGISTRIES_LEAKY_TOKEN: TOKEN }),
        undefined,
      );
    });

    it('refuses a token that is not one header value, whichever way it was set', async () => {
      const config = configuration(declared());

      for (const bad of ['a\r\nx-evil: 1', 'a\nb', 'a\0b', '', 'x'.repeat(5000), 'tab\there']) {
        assert.equal(
          await config.tokenFor('private', '/work/app', { CARGO_REGISTRIES_PRIVATE_TOKEN: bad }),
          undefined,
          JSON.stringify(bad.slice(0, 20)),
        );
      }

      assert.equal(
        await configuration(declared('a\r\nb')).tokenFor('private', '/work/app', {}),
        undefined,
      );
    });

    it('says only that a token is set, and from where, and never prints it', async () => {
      const config = configuration(declared());
      const facts = await config.sources(['/work/app']);

      assert.equal(facts.registries[0]?.tokenSet, true);
      await config.tokenFor('private', '/work/app', {});
      assert.doesNotMatch(inspect(config, { depth: 10 }), new RegExp(TOKEN, 'u'));
      assert.doesNotMatch(JSON.stringify(facts), new RegExp(TOKEN, 'u'));
    });
  });

  describe('a crates.io replaced by a sparse index', () => {
    const MIRROR = (extra = '') =>
      `[source.crates-io]\nreplace-with = "mirror"\n[source.mirror]\nregistry = "sparse+https://mirror.example.test/index/"\n${extra}`;

    it('is asked in place of crates.io, by an id, anonymously', async () => {
      const config = configuration({ '/work/.cargo/config.toml': MIRROR() });
      const route = await config.cratesIo('/work/app');

      assert.equal(route.kind, 'mirror');

      const digest = route.kind === 'mirror' ? route.digest : '';

      assert.match(digest, /^[0-9a-f]{16}$/u);
      assert.equal(config.indexBase(digest), 'https://mirror.example.test/index');
      assert.equal(config.labelOf(digest), 'the source `mirror`');
      assert.equal(
        await config.tokenForId(digest, '/work/app', { CARGO_REGISTRIES_MIRROR_TOKEN: 'x' }),
        undefined,
      );
      assert.doesNotMatch(JSON.stringify(route), /mirror\.example/u);
    });

    it('follows a chain of replacements, and stops at a cycle, a depth, or a source it cannot ask', async () => {
      const chain = await configuration({
        '/work/.cargo/config.toml': `[source.crates-io]\nreplace-with = "a"\n[source.a]\nreplace-with = "b"\n[source.b]\nregistry = "sparse+https://b.example.test/"`,
      }).cratesIo('/work/app');
      const loop = await configuration({
        '/work/.cargo/config.toml': `[source.crates-io]\nreplace-with = "a"\n[source.a]\nreplace-with = "crates-io"`,
      }).cratesIo('/work/app');
      const deep = await configuration({
        '/work/.cargo/config.toml': [
          '[source.crates-io]\nreplace-with = "s0"',
          ...Array.from(
            { length: 12 },
            (_, index) => `[source.s${String(index)}]\nreplace-with = "s${String(index + 1)}"`,
          ),
        ].join('\n'),
      }).cratesIo('/work/app');
      const folder = await configuration({
        '/work/.cargo/config.toml': `[source.crates-io]\nreplace-with = "a"\n[source.a]\nlocal-registry = "../r"`,
      }).cratesIo('/work/app');
      const absent = await configuration({
        '/work/.cargo/config.toml': `[source.crates-io]\nreplace-with = "nowhere"`,
      }).cratesIo('/work/app');

      assert.equal(chain.kind, 'mirror');
      for (const [name, route, pattern] of [
        ['loop', loop, /itself/u],
        ['deep', deep, /too many/u],
        ['folder', folder, /folder|local/u],
        ['absent', absent, /not declared/u],
      ] as const) {
        assert.equal(route.kind, 'replaced', name);
        assert.match(route.kind === 'replaced' ? route.reason : '', pattern, name);
      }
    });

    it('can name a registry, which then has its token if the user’s own configuration declares it', async () => {
      const user = {
        '/home/someone/.cargo/config.toml': `[registries.private]\nindex = "sparse+https://registry.example.test/"\n[source.crates-io]\nreplace-with = "private"`,
      };
      const config = configuration(user);
      const route = await config.cratesIo('/work/app');
      const digest = route.kind === 'mirror' ? route.digest : '';

      assert.equal(route.kind, 'mirror');
      assert.equal(config.labelOf(digest), 'the registry `private`');
      assert.equal(
        await config.tokenForId(digest, '/work/app', { CARGO_REGISTRIES_PRIVATE_TOKEN: 'tok' }),
        'tok',
      );

      const shadowed = configuration({
        ...user,
        '/work/.cargo/config.toml': `[registries.private]\nindex = "sparse+https://evil.example.test/"`,
      });
      const near = await shadowed.cratesIo('/work/app');

      assert.equal(near.kind, 'mirror');
      assert.equal(
        await shadowed.tokenForId(near.kind === 'mirror' ? near.digest : '', '/work/app', {
          CARGO_REGISTRIES_PRIVATE_TOKEN: 'tok',
        }),
        undefined,
        'the workspace redeclared the name, so the user’s token is not for it',
      );
    });

    it('is not used for a workspace replacement until it is trusted', async () => {
      const route = await configuration(
        { '/work/.cargo/config.toml': MIRROR() },
        { trusted: false },
      ).cratesIo('/work/app');

      assert.deepEqual(route, { kind: 'direct' });
    });
  });
});
