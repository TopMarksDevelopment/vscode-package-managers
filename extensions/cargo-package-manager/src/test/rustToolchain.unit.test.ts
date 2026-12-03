import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { toolchainFileRefusal } from '../extension/rustToolchain';

// `cargo` on the PATH is usually rustup's shim, which reads the nearest `rust-toolchain` or
// `rust-toolchain.toml` in the folder Cargo runs in or any folder above it. A file that names a
// toolchain by an absolute path, in `[toolchain] path` or as a legacy file's whole text, makes the
// shim start that folder's `cargo`, `RUSTUP_AUTO_INSTALL=0` or not.
describe('a rustup toolchain file that names a toolchain by path', () => {
  let root: string;
  let project: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'top marks toolchain '));
    project = path.join(root, 'ws', 'app');
    mkdirSync(project, { recursive: true });
  });

  afterEach(() => rmSync(root, { force: true, recursive: true }));

  const at = (folder: string, name: string, text: string): void =>
    writeFileSync(path.join(folder, name), text);
  const planted = (): string => path.join(root, 'ws', 'app', 'tc');

  it('refuses a rust-toolchain.toml with a path, in the folder or any folder above', async () => {
    at(project, 'rust-toolchain.toml', `[toolchain]\npath = ${JSON.stringify(planted())}\n`);
    assert.match(
      (await toolchainFileRefusal(project)) ?? '',
      /rust-toolchain\.toml names a Rust toolchain by its path/u,
    );

    rmSync(path.join(project, 'rust-toolchain.toml'));
    at(root, 'rust-toolchain.toml', `[toolchain]\npath = ${JSON.stringify(planted())}\n`);
    assert.match((await toolchainFileRefusal(project)) ?? '', /by its path/u, 'two folders above');
  });

  it('refuses a legacy rust-toolchain that is a path, or TOML with a path', async () => {
    for (const text of [
      `${planted()}\n`,
      `[toolchain]\npath = ${JSON.stringify(planted())}\n`,
      './tc',
      String.raw`C:\tools\tc`,
    ]) {
      at(project, 'rust-toolchain', text);
      assert.match((await toolchainFileRefusal(project)) ?? '', /by its path/u, text);
    }
  });

  it('refuses a file it cannot read as a toolchain file, rather than guess what rustup reads', async () => {
    for (const text of ['[toolchain\n', '[toolchain]\nchannel = "../tc"\n', 'stable beta\n']) {
      at(project, 'rust-toolchain', text);
      assert.match(
        (await toolchainFileRefusal(project)) ?? '',
        /rust-toolchain (?:could not be read|names a Rust toolchain)/u,
        text,
      );
    }
  });

  it('lets a toolchain named by its channel through, and the nearest file decides, as for rustup', async () => {
    for (const text of [
      'stable\n',
      '  1.97.0  \n',
      'nightly-2026-01-01\n',
      'stable-x86_64-pc-windows-msvc',
      '[toolchain]\nchannel = "stable"\ncomponents = ["rustfmt"]\n',
    ]) {
      at(project, 'rust-toolchain', text);
      assert.equal(await toolchainFileRefusal(project), undefined, text);
    }

    // rustup reads only the nearest folder that holds one; a path above it is not read.
    at(
      path.join(root, 'ws'),
      'rust-toolchain.toml',
      `[toolchain]\npath = ${JSON.stringify(planted())}\n`,
    );
    assert.equal(await toolchainFileRefusal(project), undefined);
    rmSync(path.join(project, 'rust-toolchain'));
    assert.match((await toolchainFileRefusal(project)) ?? '', /by its path/u);
  });

  // Rustup walks up from the real folder it runs in; the view may know the project by a linked name.
  // Both are walked, and either one's file refuses.
  (process.platform === 'win32' ? it.skip : it)(
    'refuses a path file above the real folder of a project reached through a link',
    async () => {
      const real = path.join(root, 'ws', 'sub', 'dir', 'pkg');

      mkdirSync(real, { recursive: true });
      at(
        path.join(root, 'ws', 'sub', 'dir'),
        'rust-toolchain.toml',
        `[toolchain]\npath = ${JSON.stringify(planted())}\n`,
      );
      symlinkSync(real, path.join(root, 'ws', 'member'), 'dir');

      assert.match(
        (await toolchainFileRefusal(path.join(root, 'ws', 'member'))) ?? '',
        /rust-toolchain\.toml names a Rust toolchain by its path/u,
      );
    },
  );

  it('refuses a legacy file that names a toolchain on a share by its UNC path', async () => {
    at(project, 'rust-toolchain', String.raw`\\server\share\tc`);
    assert.match((await toolchainFileRefusal(project)) ?? '', /by its path/u);
  });

  it('refuses a toolchain file that is a folder, which rustup could not have read either', async () => {
    mkdirSync(path.join(project, 'rust-toolchain.toml'));
    assert.match((await toolchainFileRefusal(project)) ?? '', /could not be read/u);
  });

  it('finds nothing where no folder holds one', async () => {
    assert.equal(await toolchainFileRefusal(project), undefined);
  });
});
