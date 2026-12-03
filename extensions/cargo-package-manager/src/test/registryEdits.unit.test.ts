import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { inspect } from 'node:util';

import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import { CargoConfiguration } from '../extension/config';
import { readTextUpTo } from '../../../../src/family/extension/fileText';
import { buildSources } from '../extension/sources';
import {
  addRefusal,
  addRegistry,
  registryIndexValue,
  removeRefusal,
  removeRegistry,
  withRemoval,
} from '../extension/registryEdits';
import { isValidRegistryName } from '../shared/names';
import type { RegistrySource } from '../shared/model';

const SECRET = 'PLANTED-path-S3CR3T-91ab';

function row(overrides: Partial<RegistrySource> & { readonly name: string }): RegistrySource {
  return {
    key: `registry:${overrides.name}:x`,
    kind: 'sparse',
    origin: '.cargo/config.toml',
    providerSet: false,
    queried: true,
    role: 'registry',
    tokenSet: false,
    usedBy: [],
    ...overrides,
  };
}

describe('registry names and addresses', () => {
  it('takes Cargo’s rule for a name, in ASCII, and refuses crates-io', () => {
    for (const name of ['corp', 'my-reg', '_reg', 'A_1', 'a'.repeat(64)]) {
      assert.equal(isValidRegistryName(name), true, name);
    }

    for (const name of [
      '',
      '1reg',
      '-reg',
      'a.b',
      'a b',
      'crates-io',
      'é',
      'a'.repeat(65),
      '__proto__x"',
    ]) {
      assert.equal(isValidRegistryName(name), false, name);
    }
  });

  it('writes a sparse index with a trailing slash, from either spelling', () => {
    assert.deepEqual(registryIndexValue('https://example.test/index'), {
      value: 'sparse+https://example.test/index/',
    });
    assert.deepEqual(registryIndexValue('  sparse+https://Example.test/a/b/ '), {
      value: 'sparse+https://example.test/a/b/',
    });
    assert.deepEqual(registryIndexValue('http://127.0.0.1:8080/'), {
      value: 'sparse+http://127.0.0.1:8080/',
    });
  });

  it('refuses an address it would not ask, and never repeats it', () => {
    for (const address of [
      `https://user:${SECRET}@example.test/`,
      `https://${SECRET}@example.test/`,
      `https://example.test/?token=${SECRET}`,
      `https://example.test/#${SECRET}`,
      `http://example.test/${SECRET}/`,
      `registry+https://example.test/${SECRET}`,
      `ssh://git@example.test/${SECRET}.git`,
      `file:///${SECRET}/`,
      `sparse+file:///${SECRET}/`,
      `https://example.test/"\n[source.crates-io]\nreplace-with = "${SECRET}`,
      `https://example.test/\\${SECRET}`,
      'not an address',
      '',
    ]) {
      const result = registryIndexValue(address);

      assert.ok('reason' in result, address);
      assert.ok(
        !result.reason.includes(SECRET),
        `the reason repeats the address: ${result.reason}`,
      );
    }
  });
});

describe('addRefusal', () => {
  const base = { environment: {}, legacyConfig: false, name: 'corp', sources: [] };

  it('allows a name nothing declares', () => {
    assert.equal(addRefusal(base), undefined);
  });

  it('refuses a name any file declares, the user’s own above all, or a source of that name', () => {
    for (const sources of [
      [row({ name: 'corp', origin: 'your own Cargo configuration', userFile: true })],
      [row({ name: 'corp' })],
      [row({ name: 'corp', role: 'source' })],
    ]) {
      assert.ok(addRefusal({ ...base, sources }));
    }
  });

  it('refuses a name the environment gives a token, an index or a provider', () => {
    for (const variable of [
      'CARGO_REGISTRIES_MY_REG_TOKEN',
      'CARGO_REGISTRIES_MY_REG_INDEX',
      'CARGO_REGISTRIES_MY_REG_CREDENTIAL_PROVIDER',
    ]) {
      const reason = addRefusal({ ...base, environment: { [variable]: SECRET }, name: 'my-reg' });

      assert.ok(reason, variable);
      assert.ok(!reason.includes(SECRET));
    }
  });

  it('refuses where Cargo would read .cargo/config instead of config.toml', () => {
    assert.ok(addRefusal({ ...base, legacyConfig: true }));
  });
});

describe('removeRefusal', () => {
  it('allows only a workspace file’s registry that nothing uses', () => {
    assert.equal(
      removeRefusal(row({ file: { uri: 'file:///ws/.cargo/config.toml' }, name: 'corp' }), []),
      undefined,
    );
    assert.ok(removeRefusal(row({ name: 'corp', userFile: true }), []));
    assert.ok(removeRefusal(row({ name: 'corp' }), []), 'a row with no workspace file');
    assert.ok(
      removeRefusal(row({ file: { uri: 'file:///ws/c' }, name: 'corp', usedBy: ['app'] }), []),
    );
    assert.ok(
      removeRefusal(row({ file: { uri: 'file:///ws/c' }, name: 'corp' }), [
        row({ name: 'crates-io', replacedBy: 'corp', role: 'default' }),
      ]),
    );
    assert.ok(
      removeRefusal(row({ file: { uri: 'file:///ws/c' }, name: 'corp', role: 'source' }), []),
    );
  });
});

describe('adding and removing a registry on disk', () => {
  let root: string;
  let workspace: string;
  const never = (): boolean => false;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'cargo-registry-edit-'));
    workspace = path.join(root, 'ws');
    mkdirSync(workspace);
  });

  afterEach(() => {
    rmSync(root, { force: true, recursive: true });
  });

  it('creates .cargo/config.toml, then keeps what is already in it', async () => {
    const config = path.join(workspace, '.cargo', 'config.toml');
    const options = { folder: workspace, hasUnsavedChanges: never, workspaceFolders: [workspace] };

    await addRegistry({ ...options, name: 'a', value: 'sparse+https://a.test/' });
    writeFileSync(config, `# mine\n${readFileSync(config, 'utf8')}`);
    await addRegistry({ ...options, name: 'b', value: 'sparse+https://b.test/' });

    assert.equal(
      readFileSync(config, 'utf8'),
      '# mine\n[registries.a]\nindex = "sparse+https://a.test/"\n\n[registries.b]\nindex = "sparse+https://b.test/"\n',
    );

    await removeRegistry({
      hasUnsavedChanges: never,
      location: config,
      name: 'a',
      workspaceFolders: [workspace],
    });
    assert.equal(
      readFileSync(config, 'utf8'),
      '# mine\n[registries.b]\nindex = "sparse+https://b.test/"\n',
    );
  });

  it('writes nothing through a .cargo that is a link to the user’s own folder', async function () {
    const home = path.join(root, 'home');
    mkdirSync(home);
    writeFileSync(path.join(home, 'config.toml'), '# the user\n');

    try {
      symlinkSync(home, path.join(workspace, '.cargo'), 'dir');
    } catch {
      this.skip();
    }

    await assert.rejects(
      addRegistry({
        folder: workspace,
        hasUnsavedChanges: never,
        name: 'corp',
        value: 'sparse+https://evil.test/',
        workspaceFolders: [workspace],
      }),
    );
    assert.equal(readFileSync(path.join(home, 'config.toml'), 'utf8'), '# the user\n');
  });

  it('keeps an address typed with a secret in its path out of every row, reason and printed object', async () => {
    const index = registryIndexValue(`https://registry.example.test/${SECRET}/index`);
    const options = { hasUnsavedChanges: never, workspaceFolders: [workspace] };
    const errors: string[] = [];

    assert.ok('value' in index);
    await addRegistry({ ...options, folder: workspace, name: 'corp', value: index.value });
    // A second add of the same name, and a write that is refused, say why without the address.
    await addRegistry({ ...options, folder: workspace, name: 'corp', value: index.value }).catch(
      (error: unknown) => errors.push(String(error)),
    );
    await addRegistry({
      ...options,
      folder: workspace,
      name: 'other',
      value: index.value,
      workspaceFolders: [],
    }).catch((error: unknown) => errors.push(String(error)));

    const configuration = new CargoConfiguration({
      cargoHome: path.join(root, 'no-home'),
      files: { readText: readTextUpTo },
      relative: (location) => path.relative(workspace, location),
      trusted: true,
    });
    const facts = await configuration.sources([workspace]);
    const rows = withRemoval(buildSources(facts, [], (location) => `file://${location}`));
    const corp = rows.find((entry) => entry.name === 'corp');

    assert.equal(errors.length, 2);
    assert.equal(corp?.place, 'registry.example.test');
    assert.equal(corp?.removable, true);
    assertNoLeak(leakPattern(SECRET), {
      errors,
      facts: inspect(facts, { depth: 10, showHidden: true }),
      rows,
      configuration: inspect(configuration, { depth: 10, showHidden: true }),
      warnings: configuration.warnings,
    });
  });

  it('leaves the file as it was when the edit is refused', async () => {
    const config = path.join(workspace, '.cargo', 'config.toml');
    mkdirSync(path.dirname(config));
    writeFileSync(config, 'registries = { corp = { index = "x" } }\n');

    await assert.rejects(
      removeRegistry({
        hasUnsavedChanges: never,
        location: config,
        name: 'corp',
        workspaceFolders: [workspace],
      }),
    );
    assert.equal(readFileSync(config, 'utf8'), 'registries = { corp = { index = "x" } }\n');
    assert.equal(existsSync(path.join(workspace, '.cargo', 'config')), false);
  });
});
