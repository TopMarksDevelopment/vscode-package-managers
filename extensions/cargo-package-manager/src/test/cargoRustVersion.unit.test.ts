import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { cargoVersion, ScratchWorkspace } from './support/realCargo';

/**
 * What the Cargo design says about `rust-version`, put to the Cargo on this machine: a directory
 * source of one crate whose versions each declare one, offline. They skip when there is no Cargo.
 * The answers they hold were seen with Cargo 1.97.0.
 */
describe('rust-version, against a real Cargo', function () {
  this.timeout(120_000);

  let workspace: ScratchWorkspace;

  const lockedFoo = (): string | undefined =>
    /name = "foo"\nversion = "([^"]+)"/u.exec(
      readFileSync(path.join(workspace.project, 'Cargo.lock'), 'utf8'),
    )?.[1];
  const manifest = (edition: string, deps: string, extra = ''): void =>
    writeFileSync(
      path.join(workspace.project, 'Cargo.toml'),
      `[package]\nname = "project"\nversion = "0.1.0"\nedition = "${edition}"\nrust-version = "1.85"\n${extra}[dependencies]\n${deps}`,
    );
  const lockFresh = async (): Promise<void> => {
    rmSync(path.join(workspace.project, 'Cargo.lock'), { force: true });
    const { code, output } = await workspace.cargo(['generate-lockfile']);

    assert.equal(code, 0, output);
  };

  beforeEach(async function () {
    // Edition 2024 and resolver 3 need Cargo 1.85.
    const [, major, minor] = /^cargo (\d+)\.(\d+)/u.exec((await cargoVersion()) ?? '') ?? [];

    if (!major || Number(major) < 1 || (Number(major) === 1 && Number(minor) < 85)) {
      this.skip();
    }

    // 1.0.0 and 1.2.0 fit a project at Rust 1.85, and 1.3.0 needs 1.99.
    workspace = new ScratchWorkspace('foo', [
      { rustVersion: '1.60', version: '1.0.0' },
      { rustVersion: '1.80', version: '1.2.0' },
      { rustVersion: '1.99', version: '1.3.0' },
    ]);
  });

  afterEach(() => workspace?.dispose());

  it('is ignored by the lock under resolver 2, the edition 2021 default: the highest version is locked', async () => {
    manifest('2021', 'foo = "1"\n');
    await lockFresh();

    assert.equal(lockedFoo(), '1.3.0');
  });

  it('is honoured by the lock under resolver 3 (edition 2024, or resolver = "3"): the highest that fits', async () => {
    manifest('2024', 'foo = "1"\n');
    await lockFresh();
    assert.equal(lockedFoo(), '1.2.0');

    manifest('2021', 'foo = "1"\n', '[workspace]\nresolver = "3"\n');
    await lockFresh();
    assert.equal(lockedFoo(), '1.2.0');
  });

  it('is honoured under resolver 2 too once the configuration asks for the fallback', async () => {
    writeFileSync(
      path.join(workspace.project, '.cargo', 'config.toml'),
      '[source.crates-io]\nreplace-with = "vendored"\n[source.vendored]\ndirectory = "../registry"\n[resolver]\nincompatible-rust-versions = "fallback"\n',
    );
    manifest('2021', 'foo = "1"\n');
    await lockFresh();

    assert.equal(lockedFoo(), '1.2.0');
  });

  it('is honoured by cargo add whatever the resolver: the newest version that fits is written', async () => {
    manifest('2021', '');
    await workspace.cargo(['add', 'foo', '--offline']);

    assert.match(
      readFileSync(path.join(workspace.project, 'Cargo.toml'), 'utf8'),
      /^foo = "1\.2\.0"$/mu,
    );
  });

  it('falls back to the highest version when none fits, under resolver 3', async () => {
    workspace.yank('1.0.0');
    workspace.yank('1.2.0');
    workspace.publish({ rustVersion: '1.98', version: '1.4.0' });
    manifest('2024', 'foo = "1"\n');
    await lockFresh();

    assert.equal(lockedFoo(), '1.4.0');
  });
});
