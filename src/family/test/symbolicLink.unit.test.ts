import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { isSymbolicLink } from '../extension/symbolicLink';

/** Whether creating a link failed because the system refuses it, as Windows does without Developer Mode. */
const linksRefused = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && (error.code === 'EPERM' || error.code === 'EACCES');

describe('isSymbolicLink', () => {
  let directory: string;

  before(function () {
    directory = mkdtempSync(path.join(tmpdir(), 'top-marks-links-'));
    mkdirSync(path.join(directory, 'folder'));
    writeFileSync(path.join(directory, 'file'), 'x');

    try {
      symlinkSync(path.join(directory, 'file'), path.join(directory, 'link-to-file'));
      symlinkSync(path.join(directory, 'missing'), path.join(directory, 'dangling'));
      symlinkSync(path.join(directory, 'folder'), path.join(directory, 'link-to-folder'), 'dir');
    } catch (error) {
      // Windows refuses links to a user without Developer Mode; CI's runners can make them.
      if (linksRefused(error)) {
        this.skip();
      }

      throw error;
    }
  });

  after(() => {
    rmSync(directory, { force: true, recursive: true });
  });

  it('says a link is one, to a file, to a folder and to nothing at all', async () => {
    for (const name of ['link-to-file', 'link-to-folder', 'dangling']) {
      assert.equal(await isSymbolicLink(path.join(directory, name)), true, name);
    }
  });

  it('says a file, a folder and a place with nothing in it are not', async () => {
    for (const name of ['file', 'folder', 'nothing-here']) {
      assert.equal(await isSymbolicLink(path.join(directory, name)), false, name);
    }
  });

  it('looks at the last part of the path, not at a folder on the way to it', async () => {
    // A workspace itself may sit behind a link, and the file in it is still the file.
    const through = path.join(directory, 'link-to-folder', 'inside');
    writeFileSync(path.join(directory, 'folder', 'inside'), 'x');

    assert.equal(await isSymbolicLink(through), false);
  });
});
