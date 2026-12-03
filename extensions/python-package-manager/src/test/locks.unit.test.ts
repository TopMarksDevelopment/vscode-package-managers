import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { assertFast } from '../../../../src/family/test/support/timing';
import { parsePoetryLock, parseUvLock } from '../extension/locks';

const fixture = (name: string): string =>
  readFileSync(path.join(__dirname, 'fixtures', 'workspace', name), 'utf8');

const REGISTRY = { address: 'http://127.0.0.1:18700/simple/', kind: 'registry' } as const;

describe('a uv.lock, as uv wrote it for the fixture workspace', () => {
  const lock = parseUvLock(fixture('uv-workspace/uv.lock'));
  const core = { name: 'core', path: 'packages/core' };

  it('says what a project locked, table by table', () => {
    assert.deepEqual(lock.locked({ name: 'root-app', path: '' }, { kind: 'runtime' }, 'alpha'), {
      kind: 'locked',
      source: REGISTRY,
      version: '1.1.0',
    });
    assert.deepEqual(lock.locked(core, { kind: 'runtime' }, 'delta'), {
      kind: 'locked',
      source: REGISTRY,
      version: '1.0.0',
    });
    assert.equal(lock.locked(core, { kind: 'optional', name: 'speed' }, 'alpha').kind, 'locked');
    assert.equal(lock.locked(core, { kind: 'group', name: 'lint' }, 'alpha').kind, 'locked');
    assert.equal(lock.locked(core, { kind: 'group', name: 'dev' }, 'delta').kind, 'locked');
  });

  it('finds a name however the manifest spells it', () => {
    assert.deepEqual(lock.locked(core, { kind: 'runtime' }, 'Beta_Pkg'), {
      kind: 'locked',
      source: REGISTRY,
      version: '0.1.0',
    });
  });

  it('has no one version for a name locked twice, each under its own marker', () => {
    const forked = lock.locked(
      { name: 'tools', path: 'packages/tools' },
      { kind: 'runtime' },
      'forked',
    );

    assert.equal(forked.kind, 'unknown');
    assert.match(forked.kind === 'unknown' ? forked.reason : '', /more than one version/u);
  });

  it('says a direct reference and a folder are not from a registry', () => {
    const tools = { name: 'tools', path: 'packages/tools' };

    assert.deepEqual(lock.locked(tools, { kind: 'runtime' }, 'wheelfile'), {
      kind: 'locked',
      source: { kind: 'local' },
      version: '1.0.0',
    });
    assert.equal(lock.locked(tools, { kind: 'runtime' }, 'vendored').kind, 'locked');
  });

  it('does not answer for a table that does not hold the name, or for another project', () => {
    assert.match(JSON.stringify(lock.locked(core, { kind: 'runtime' }, 'alpha')), /out of date/u);
    assert.match(
      JSON.stringify(lock.locked(core, { kind: 'group', name: 'nope' }, 'alpha')),
      /out of date/u,
    );
    assert.match(
      JSON.stringify(
        lock.locked({ name: 'core', path: 'packages/tools' }, { kind: 'runtime' }, 'delta'),
      ),
      /no entry for this project/u,
    );
    assert.match(
      JSON.stringify(
        lock.locked({ name: 'stranger', path: 'elsewhere' }, { kind: 'runtime' }, 'delta'),
      ),
      /no entry for this project/u,
    );
  });

  it('reads the lock of a folder the workspace excludes as its own', () => {
    const own = parseUvLock(fixture('uv-workspace/scripts/standalone/uv.lock'));

    assert.equal(
      JSON.stringify(own.locked({ name: 'standalone', path: '' }, { kind: 'runtime' }, 'delta')),
      JSON.stringify({ kind: 'locked', source: REGISTRY, version: '1.0.0' }),
    );
  });
});

describe('a poetry.lock, as Poetry wrote it for the fixture projects', () => {
  const project = { name: 'poetry-legacy', path: '' };

  it('says which version is locked, by name', () => {
    const lock = parsePoetryLock(fixture('poetry-legacy/poetry.lock'));

    assert.deepEqual(lock.locked(project, { kind: 'runtime' }, 'alpha'), {
      kind: 'locked',
      source: { address: 'http://127.0.0.1:18700/simple', kind: 'registry' },
      version: '1.2.0',
    });
    assert.equal(lock.locked(project, { kind: 'runtime' }, 'Beta.Pkg').kind, 'locked');
    assert.deepEqual(lock.locked(project, { kind: 'runtime' }, 'local-lib'), {
      kind: 'locked',
      source: { kind: 'local' },
      version: '0.0.1',
    });
  });

  it('has no one version for a name locked twice, and none for a name it does not hold', () => {
    const lock = parsePoetryLock(fixture('poetry-legacy/poetry.lock'));

    assert.match(
      JSON.stringify(lock.locked(project, { kind: 'group', name: 'dev' }, 'forked')),
      /more than one version/u,
    );
    assert.match(JSON.stringify(lock.locked(project, { kind: 'runtime' }, 'gone')), /out of date/u);
  });

  it('reads an entry with no source table as a package from PyPI', () => {
    const lock = parsePoetryLock(
      '[[package]]\nname = "requests"\nversion = "2.31.0"\n\n[metadata]\nlock-version = "2.0"\n',
    );

    assert.deepEqual(lock.locked(project, { kind: 'runtime' }, 'requests'), {
      kind: 'locked',
      source: { kind: 'none' },
      version: '2.31.0',
    });
  });
});

describe('a hostile lock', () => {
  const project = { name: 'a', path: '' };

  it('is not read when its version is not one this view knows, and says which', () => {
    assert.throws(() => parseUvLock('version = 2\n'), /lock version 2/u);
    assert.throws(() => parseUvLock('[[package]]\nname = "a"\n'), /no lock version/u);
    assert.throws(() => parseUvLock('version = "1"\n'), /no lock version/u);
    assert.throws(
      () => parsePoetryLock('[metadata]\nlock-version = "3.0"\n'),
      /lock version 3\.0/u,
    );
    assert.throws(
      () => parsePoetryLock('[[package]]\nname = "a"\nversion = "1"\n'),
      /no lock version/u,
    );
    assert.throws(
      () => parsePoetryLock(`[metadata]\nlock-version = "${'9'.repeat(500)}"\n`),
      /lock version 9{16},/u,
    );
  });

  it('passes over entries that are not packages, names that are not names and versions that are not versions', () => {
    const lock = parseUvLock(
      'version = 1\npackage = [3, "x", { name = 7 }, { name = "../etc", version = "1" }, { name = "ok", version = "one" },' +
        ' { name = "a", version = "1", source = { virtual = "." }, dependencies = [4, { name = "ok" }, { name = "__proto__" }] }]\n',
    );

    assert.match(
      JSON.stringify(lock.locked(project, { kind: 'runtime' }, 'ok')),
      /does not say which version/u,
    );
    assert.match(
      JSON.stringify(lock.locked(project, { kind: 'runtime' }, 'constructor')),
      /out of date/u,
    );
  });

  it('does not take a registry that is not text, or a folder that climbs out, for the project', () => {
    const lock = parseUvLock(
      'version = 1\n[[package]]\nname = "a"\nversion = "1"\nsource = { editable = "../../elsewhere" }\ndependencies = [{ name = "b" }]\n' +
        '[[package]]\nname = "b"\nversion = "2"\nsource = { registry = 5 }\n',
    );

    assert.match(
      JSON.stringify(lock.locked(project, { kind: 'runtime' }, 'b')),
      /no entry for this project/u,
    );
    assert.deepEqual(
      lock.locked({ name: 'a', path: '../../elsewhere' }, { kind: 'runtime' }, 'b'),
      {
        kind: 'locked',
        source: { kind: 'local' },
        version: '2',
      },
    );
  });

  it('keeps nothing of a poetry.lock source but its kind and address', () => {
    const lock = parsePoetryLock(
      '[[package]]\nname = "a"\nversion = "1"\n[package.source]\ntype = "git"\nurl = "https://user:hunter2@example.test/r.git"\n' +
        '[metadata]\nlock-version = "2.1"\n',
    );

    assert.deepEqual(lock.locked(project, { kind: 'runtime' }, 'a'), {
      kind: 'locked',
      source: { kind: 'local' },
      version: '1',
    });
  });

  it('refuses a lock of more packages than any real one holds', () => {
    assert.throws(
      () => parseUvLock(`version = 1\npackage = [${'{name="a"},'.repeat(100_001)}]\n`),
      /more than 100000 packages/u,
    );
  });

  it('reads a large lock, and asks it many times, without waiting', () => {
    const packages = Array.from(
      { length: 20_000 },
      (_, index) =>
        `[[package]]\nname = "p${String(index)}"\nversion = "1.${String(index)}"\nsource = { registry = "https://example.test/simple" }\n`,
    ).join('');
    const dependencies = Array.from(
      { length: 20_000 },
      (_, index) => `{ name = "p${String(index)}" }`,
    ).join(',');
    const text = `version = 1\n${packages}[[package]]\nname = "a"\nversion = "1"\nsource = { virtual = "." }\ndependencies = [${dependencies}]\n`;

    assertFast(
      'reading a large uv.lock',
      () => {
        const lock = parseUvLock(text);

        for (let index = 0; index < 200; index += 1) {
          lock.locked(project, { kind: 'runtime' }, `p${String(index * 7)}`);
        }
      },
      5000,
    );
  });
});

describe('locks the tools wrote against PyPI itself, as captured', () => {
  const pypi = (name: string): string =>
    readFileSync(path.join(__dirname, 'fixtures', 'workspace-pypi', name), 'utf8');

  it('uv names PyPI’s Simple API as the registry of each package', () => {
    const lock = parseUvLock(pypi('uv-pypi/uv.lock'));
    const project = { name: 'uv-pypi', path: '' };

    assert.deepEqual(lock.locked(project, { kind: 'runtime' }, 'six'), {
      kind: 'locked',
      source: { address: 'https://pypi.org/simple', kind: 'registry' },
      version: '1.16.0',
    });
    assert.equal(lock.locked(project, { kind: 'runtime' }, 'idna').kind, 'locked');
    // uv forked `iniconfig` by Python version (2.1.0 below 3.10, 2.3.1 from it), so it has no one
    // version: seen here in a real lock, as in the scratch one.
    assert.equal(lock.locked(project, { kind: 'group', name: 'dev' }, 'iniconfig').kind, 'unknown');
  });

  it('Poetry writes no source for a package from PyPI', () => {
    const lock = parsePoetryLock(pypi('poetry-pypi/poetry.lock'));
    const project = { name: 'poetry-pypi', path: '' };

    assert.deepEqual(lock.locked(project, { kind: 'runtime' }, 'six'), {
      kind: 'locked',
      source: { kind: 'none' },
      version: '1.16.0',
    });
    assert.deepEqual(lock.locked(project, { kind: 'group', name: 'dev' }, 'iniconfig'), {
      kind: 'locked',
      source: { kind: 'none' },
      version: '2.1.0',
    });
  });
});
