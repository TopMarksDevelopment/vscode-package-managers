import assert from 'node:assert/strict';
import path from 'node:path';

import { parentFolderPath } from '../extension/diskPaths';

describe('the folder above a folder', () => {
  it('ends at the root of the disk on Linux and macOS', () => {
    assert.equal(parentFolderPath('/home/user/ws', path.posix), '/home/user');
    assert.equal(parentFolderPath('/home', path.posix), '/');
    assert.equal(parentFolderPath('/', path.posix), undefined);
  });

  it('ends at a drive’s root or a share’s on Windows', () => {
    assert.equal(parentFolderPath('C:\\Users\\ws', path.win32), 'C:\\Users');
    assert.equal(parentFolderPath('C:\\Users', path.win32), 'C:\\');
    assert.equal(parentFolderPath('C:\\', path.win32), undefined);
    assert.equal(parentFolderPath('\\\\server\\share\\ws', path.win32), '\\\\server\\share\\');
    assert.equal(parentFolderPath('\\\\server\\share\\', path.win32), undefined);
  });
});
