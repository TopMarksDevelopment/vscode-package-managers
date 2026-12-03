import assert from 'node:assert/strict';
import type { symlinkSync } from 'node:fs';
import { mkdtempSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { linkOrSkip, NO_PRIVILEGE } from './support/links';

// A Windows account without the privilege cannot make a symbolic link; only that skips.
describe('linkOrSkip', () => {
  const failing =
    (code: string): typeof symlinkSync =>
    () => {
      throw Object.assign(new Error(`${code}: made up`), { code });
    };

  it('makes the link as symlinkSync does', function () {
    const folder = mkdtempSync(path.join(tmpdir(), 'top marks links '));

    try {
      writeFileSync(path.join(folder, 'file'), 'x');
      linkOrSkip(this, path.join(folder, 'file'), path.join(folder, 'link'));
      assert.equal(readlinkSync(path.join(folder, 'link')), path.join(folder, 'file'));
    } finally {
      rmSync(folder, { force: true, recursive: true });
    }
  });

  it('skips the test, saying why in its title, only when the link is refused with EPERM', () => {
    let skipped = false;
    const runnable = { title: 'a test' };
    const context = {
      skip: () => {
        skipped = true;
        throw new Error('skipped');
      },
      test: runnable,
    } as unknown as Mocha.Context;

    assert.throws(() => linkOrSkip(context, 'a', 'b', undefined, failing('EPERM'), {}), /skipped/u);
    assert.equal(skipped, true);
    assert.equal(runnable.title, `a test (${NO_PRIVILEGE})`);
  });

  // CI's runners can make links, so one refused there is a fault, not a desktop's limit.
  it('fails, not skips, on EPERM where CI is set', () => {
    const context = {
      skip: () => assert.fail('not skipped on CI'),
      test: { title: 'a test' },
    } as unknown as Mocha.Context;

    for (const ci of ['true', '1']) {
      assert.throws(
        () => linkOrSkip(context, 'a', 'b', undefined, failing('EPERM'), { CI: ci }),
        /EPERM/u,
        ci,
      );
    }
  });

  it('lets any other failure fail the test', () => {
    const context = {
      skip: () => assert.fail('not skipped'),
      test: { title: 'a test' },
    } as unknown as Mocha.Context;

    for (const code of ['EEXIST', 'ENOENT', 'EACCES']) {
      assert.throws(
        () => linkOrSkip(context, 'a', 'b', undefined, failing(code)),
        new RegExp(code, 'u'),
      );
    }
  });
});
