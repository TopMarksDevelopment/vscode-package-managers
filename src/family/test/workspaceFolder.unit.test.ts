import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  filesOnDisk,
  isInside,
  isInsideWorkspaceFolder,
  localFolderPaths,
  localFolders,
} from '../extension/workspaceFolder';

/**
 * Links to folders are made as junctions, which Windows lets any user make (a symbolic link needs
 * Developer Mode there); elsewhere the type is ignored and a symbolic link is made.
 */
function linkFolder(target: string, link: string): void {
  symlinkSync(target, link, 'junction');
}

describe('isInsideWorkspaceFolder', () => {
  let root: string;
  let workspace: string;
  let outside: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'top-marks-workspace-folder-'));
    workspace = path.join(root, 'ws');
    outside = path.join(root, 'home');
    mkdirSync(path.join(workspace, 'app'), { recursive: true });
    mkdirSync(outside);
  });

  afterEach(() => {
    rmSync(root, { force: true, recursive: true });
  });

  it('says a file in a workspace folder, or in a folder of it not made yet, is inside', async () => {
    assert.equal(await isInsideWorkspaceFolder(path.join(workspace, '.npmrc'), [workspace]), true);
    assert.equal(
      await isInsideWorkspaceFolder(path.join(workspace, 'app', '.npmrc'), [workspace]),
      true,
    );
    assert.equal(
      await isInsideWorkspaceFolder(path.join(workspace, 'new', 'deeper', 'file'), [workspace]),
      true,
    );
  });

  it('says a file outside every workspace folder is not inside', async () => {
    assert.equal(await isInsideWorkspaceFolder(path.join(outside, '.npmrc'), [workspace]), false);
    assert.equal(await isInsideWorkspaceFolder(path.join(workspace, '.npmrc'), []), false);
  });

  it('follows a folder on the way that is a link out of the workspace', async () => {
    linkFolder(outside, path.join(workspace, 'linked'));

    assert.equal(
      await isInsideWorkspaceFolder(path.join(workspace, 'linked', '.npmrc'), [workspace]),
      false,
    );
    // A folder not made yet under the link would be made outside too.
    assert.equal(
      await isInsideWorkspaceFolder(path.join(workspace, 'linked', 'new', '.npmrc'), [workspace]),
      false,
    );
  });

  it('allows a workspace that is itself behind a link', async () => {
    const behind = path.join(root, 'behind');
    linkFolder(workspace, behind);

    assert.equal(await isInsideWorkspaceFolder(path.join(behind, '.npmrc'), [behind]), true);
    assert.equal(await isInsideWorkspaceFolder(path.join(workspace, '.npmrc'), [behind]), true);
  });

  it('allows a file in any one of several workspace folders', async () => {
    const second = path.join(root, 'second');
    mkdirSync(second);

    assert.equal(
      await isInsideWorkspaceFolder(path.join(second, '.npmrc'), [workspace, second]),
      true,
    );
  });

  it('says a folder whose name only begins with two dots is inside', async () => {
    mkdirSync(path.join(workspace, '..app'));

    assert.equal(
      await isInsideWorkspaceFolder(path.join(workspace, '..app', 'x.toml'), [workspace]),
      true,
    );
  });
});

describe('isInside', () => {
  it('tells a folder named with two dots from the parent, by each system\u2019s rules', () => {
    assert.equal(isInside('/ws/..git', '/ws', path.posix), true);
    assert.equal(isInside('/ws/../git', '/ws', path.posix), false);
    assert.equal(isInside('/ws', '/ws', path.posix), true);
    assert.equal(isInside('/wsx', '/ws', path.posix), false);
    assert.equal(isInside(String.raw`C:\ws\..bin`, String.raw`C:\ws`, path.win32), true);
    assert.equal(isInside(String.raw`D:\ws`, String.raw`C:\ws`, path.win32), false);
  });
});

describe('localFolderPaths', () => {
  const folder = (scheme: string, fsPath: string) => ({ uri: { fsPath, scheme } });

  it('keeps only the folders on this disk', () => {
    assert.deepEqual(
      localFolderPaths([folder('file', '/ws'), folder('x-any', '/'), folder('vscode-vfs', '/r')]),
      ['/ws'],
    );
    assert.deepEqual(localFolderPaths(undefined), []);
  });

  // A committed `.code-workspace` lists `{"uri": "x-any:/"}`, whose `fsPath` is `/`. Taken for a
  // local folder, it would make every path on the disk inside the workspace, and switch the
  // linked-folder check off.
  it('leaves a folder of another scheme out of the linked-folder check', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'top-marks-workspace-scheme-'));

    try {
      const workspace = path.join(root, 'ws');
      const outside = path.join(root, 'home', '.cargo');
      mkdirSync(workspace);
      mkdirSync(outside, { recursive: true });

      const folders = [folder('file', workspace), folder('x-any', path.parse(root).root)];

      assert.equal(
        await isInsideWorkspaceFolder(path.join(outside, 'config.toml'), localFolderPaths(folders)),
        false,
      );
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe('localFolders', () => {
  it('keeps the folders on this disk as they were given, for a caller that needs more than a path', () => {
    const local = { name: 'ws', uri: { fsPath: '/ws', scheme: 'file' } };
    const other = { name: 'any', uri: { fsPath: '/', scheme: 'x-any' } };

    assert.deepEqual(localFolders([local, other]), [local]);
    assert.deepEqual(localFolders(undefined), []);
  });
});

describe('filesOnDisk', () => {
  // A file found under a folder of another scheme also has an `fsPath`, which names a file of this
  // disk the repository chose; read, or run in, it would be the user's file, not the repository's.
  it('keeps only the files on this disk', () => {
    const local = { fsPath: '/ws/pyproject.toml', scheme: 'file' };

    assert.deepEqual(filesOnDisk([local, { fsPath: '/pyproject.toml', scheme: 'x-any' }]), [local]);
  });
});
