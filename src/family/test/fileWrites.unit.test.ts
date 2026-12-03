import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  FileTransaction,
  MAX_KEPT_BYTES,
  readEditableText,
  samePath,
  writeRefusal,
} from '../extension/fileWrites';

describe('fileWrites', () => {
  let root: string;
  let workspace: string;
  let outside: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'cargo-writes-'));
    workspace = path.join(root, 'ws');
    outside = path.join(root, 'home');
    mkdirSync(workspace);
    mkdirSync(path.join(outside, '.cargo'), { recursive: true });
    writeFileSync(path.join(outside, '.cargo', 'config.toml'), '# the user\n');
  });

  afterEach(() => {
    rmSync(root, { force: true, recursive: true });
  });

  const never = (): boolean => false;

  it('allows a file inside a workspace folder, existing or not', async () => {
    writeFileSync(path.join(workspace, 'Cargo.toml'), '');

    assert.equal(
      await writeRefusal(path.join(workspace, 'Cargo.toml'), [workspace], never),
      undefined,
    );
    assert.equal(
      await writeRefusal(path.join(workspace, '.cargo', 'config.toml'), [workspace], never),
      undefined,
    );
  });

  it('refuses a file outside every workspace folder, the user’s own configuration included', async () => {
    const reason = await writeRefusal(
      path.join(outside, '.cargo', 'config.toml'),
      [workspace],
      never,
    );

    assert.ok(reason);
    assert.ok(!reason.includes(outside), 'the reason does not name the path');
  });

  it('refuses a .cargo folder that is a link out of the workspace, and a file that is a link', async function () {
    try {
      symlinkSync(path.join(outside, '.cargo'), path.join(workspace, '.cargo'), 'dir');
      symlinkSync(path.join(outside, '.cargo', 'config.toml'), path.join(workspace, 'Cargo.toml'));
    } catch {
      this.skip();
    }

    assert.ok(
      await writeRefusal(path.join(workspace, '.cargo', 'config.toml'), [workspace], never),
    );
    assert.ok(await writeRefusal(path.join(workspace, 'Cargo.toml'), [workspace], never));
  });

  it('allows a workspace that is itself behind a link', async function () {
    const behind = path.join(root, 'link');

    try {
      symlinkSync(workspace, behind, 'dir');
    } catch {
      this.skip();
    }

    assert.equal(await writeRefusal(path.join(behind, 'Cargo.toml'), [behind], never), undefined);
  });

  it('refuses a file with unsaved editor changes', async () => {
    const file = path.join(workspace, 'Cargo.toml');
    writeFileSync(file, '');

    assert.ok(await writeRefusal(file, [workspace], (location) => location === file));
  });

  it('reads only UTF-8 text it can write back byte for byte', async () => {
    const file = path.join(workspace, 'Cargo.toml');

    writeFileSync(file, '﻿[package]\r\nname = "é"\r\n');
    assert.equal(await readEditableText(file, 1000), '﻿[package]\r\nname = "é"\r\n');

    writeFileSync(file, Buffer.from([0x61, 0xff, 0x0a]));
    await assert.rejects(readEditableText(file, 1000));

    writeFileSync(file, 'x'.repeat(2000));
    await assert.rejects(readEditableText(file, 1000));
    assert.equal(await readEditableText(path.join(workspace, 'missing.toml'), 1000), undefined);
  });

  it('puts every file back, and removes what it created, when asked to', async () => {
    const manifest = path.join(workspace, 'Cargo.toml');
    const lock = path.join(workspace, 'Cargo.lock');
    const config = path.join(workspace, '.cargo', 'config.toml');
    writeFileSync(manifest, 'before\r\n');
    writeFileSync(lock, Buffer.from([0x00, 0xff]));

    const transaction = new FileTransaction();
    await transaction.keep(lock);
    await transaction.write(manifest, 'after');
    await transaction.write(config, '[registries.x]\n');
    writeFileSync(lock, 'changed by Cargo');

    assert.equal(readFileSync(config, 'utf8'), '[registries.x]\n');
    await transaction.restore();

    assert.equal(readFileSync(manifest, 'utf8'), 'before\r\n');
    assert.deepEqual([...readFileSync(lock)], [0x00, 0xff]);
    assert.equal(existsSync(config), false);
    assert.equal(existsSync(path.dirname(config)), false, 'the .cargo folder it made is gone');
  });

  it('keeps no file through a link, so a failed change cannot copy a link’s target into the workspace', async function () {
    const lock = path.join(workspace, 'Cargo.lock');
    const victim = path.join(outside, '.cargo', 'config.toml');

    try {
      symlinkSync(victim, lock);
    } catch {
      this.skip();
    }

    const transaction = new FileTransaction();
    const refusal = await transaction.keep(lock).then(
      () => undefined,
      (error: unknown) => error as Error,
    );

    assert.ok(refusal, 'a link is refused, not read');
    assert.ok(!refusal.message.includes(outside), 'the reason does not name the target');
    await transaction.restore();
    assert.ok(lstatSync(lock).isSymbolicLink(), 'the link is left as it was');
    assert.equal(readFileSync(lock, 'utf8'), '# the user\n', 'still the link, not a copy');
    assert.equal(readFileSync(victim, 'utf8'), '# the user\n');
  });

  it('keeps only a regular file no larger than it can hold, and waits on no pipe', async () => {
    const transaction = new FileTransaction();
    const folder = path.join(workspace, 'Cargo.lock');
    mkdirSync(folder);
    await assert.rejects(transaction.keep(folder));

    const large = path.join(workspace, 'pom.xml');
    writeFileSync(large, '');
    truncateSync(large, MAX_KEPT_BYTES + 1);
    await assert.rejects(transaction.keep(large), /too large/u);

    if (process.platform !== 'win32') {
      // A named pipe is refused at once rather than waited on for ever.
      const pipe = path.join(workspace, 'Cargo.toml');
      execFileSync('mkfifo', [pipe]);
      await assert.rejects(transaction.keep(pipe), /not a file/u);
      await assert.rejects(readEditableText(pipe, 1000), /not a file/u);
    }

    await transaction.keep(path.join(workspace, 'missing.toml'));
    await transaction.restore();
    assert.equal(existsSync(path.join(workspace, 'missing.toml')), false);
  });

  // The size was checked once and the file then read to its end, so a file longer than it said (one
  // that grew during the read, or one whose size reads as 0, as Linux's /proc files do) was kept,
  // or read to be edited, whole. What is read is bounded by the bytes read.
  (process.platform === 'linux' ? it : it.skip)(
    'reads a file to its bound by the bytes read, not by the size it reports',
    async () => {
      assert.equal(statSync('/proc/self/status').size, 0);

      await assert.rejects(
        new FileTransaction({ maxKeptBytes: 100 }).keep('/proc/self/status'),
        /too large to keep a copy of/u,
      );
      await new FileTransaction().keep('/proc/self/status');

      assert.match((await readEditableText('/proc/self/status', 100_000)) ?? '', /^Name:/u);
      await assert.rejects(readEditableText('/proc/self/status', 50), /too large to edit here/u);
    },
  );

  it('writes bytes as given, so a caller that encodes its own text keeps its encoding', async () => {
    const project = path.join(workspace, 'App.csproj');
    const before = Buffer.from('\ufeff<Project />\r\n', 'utf16le');
    const after = Buffer.from('\ufeff<Project Sdk="x" />\r\n', 'utf16le');
    writeFileSync(project, before);

    const transaction = new FileTransaction();
    await transaction.write(project, new Uint8Array(after));

    assert.deepEqual(readFileSync(project), after);
    await transaction.restore();
    assert.deepEqual(readFileSync(project), before);
  });

  it('tells an unsaved file under another case apart only where the file system does', () => {
    const lower = path.join(path.resolve('/ws'), 'cargo.toml');
    const upper = path.join(path.resolve('/ws'), 'Cargo.toml');

    assert.equal(samePath(lower, upper, 'win32'), true);
    assert.equal(samePath(lower, upper, 'darwin'), true);
    assert.equal(samePath(lower, upper, 'linux'), false);
    assert.equal(
      samePath(upper, path.join(path.resolve('/ws'), 'x', '..', 'Cargo.toml'), 'linux'),
      true,
    );
  });

  it('replaces a link swapped in after the checks instead of writing through it, and keeps the mode', async function () {
    const target = path.join(workspace, 'Cargo.toml');
    const victim = path.join(outside, '.cargo', 'config.toml');
    writeFileSync(target, 'before\n', { mode: 0o640 });

    const transaction = new FileTransaction();
    await transaction.keep(target);
    rmSync(target);

    try {
      symlinkSync(victim, target);
    } catch {
      this.skip();
    }

    await transaction.write(target, 'after\n');

    assert.equal(readFileSync(victim, 'utf8'), '# the user\n', 'the link’s target is untouched');
    assert.equal(readFileSync(target, 'utf8'), 'after\n');
    assert.deepEqual(
      readdirSync(workspace).filter((name) => name.endsWith('.tmp')),
      [],
      'no temporary file is left',
    );

    if (process.platform !== 'win32') {
      writeFileSync(path.join(workspace, 'kept.toml'), 'x', { mode: 0o640 });
      const kept = new FileTransaction();
      await kept.write(path.join(workspace, 'kept.toml'), 'y');
      assert.equal(statSync(path.join(workspace, 'kept.toml')).mode & 0o777, 0o640);
    }
  });
});
