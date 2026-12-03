import assert from 'node:assert/strict';

import { folderOnDisk, foldersOnDisk, manifestsOnDisk } from '../extension/localFiles';

/**
 * A committed `.code-workspace` can list a folder of another scheme, whose files still have an
 * `fsPath` naming a folder of this disk the repository chose. Only `file:` manifests are listed,
 * only `file:` folders count, and a change runs only in a folder on this disk.
 */
const uri = (text: string) => ({
  fsPath: text.replace(/^[a-z-]+:(\/\/[^/]*)?/iu, ''),
  scheme: text.slice(0, text.indexOf(':')),
  toString: () => text,
});

describe('the JavaScript manager keeps to this disk', () => {
  it('lists only the manifests found on this disk', () => {
    assert.deepEqual(
      manifestsOnDisk([
        uri('file:///ws/app/package.json'),
        uri('x-any:/etc/package.json'),
        uri('vscode-remote://ssh-remote+host/home/package.json'),
        uri('untitled:/package.json'),
      ]),
      ['file:///ws/app/package.json'],
    );
  });

  it('counts only the workspace folders on this disk', () => {
    assert.deepEqual(foldersOnDisk([{ uri: uri('x-any:/') }, { uri: uri('file:///ws') }]), [
      'file:///ws',
    ]);
    assert.deepEqual(foldersOnDisk(undefined), []);
  });

  it('gives a folder to run in only when it is on this disk', () => {
    assert.equal(folderOnDisk(uri('file:///ws/app')), '/ws/app');
    assert.equal(folderOnDisk(uri('x-any:/etc')), undefined);
    assert.equal(folderOnDisk(uri('FILE:/etc')), undefined);
  });
});
