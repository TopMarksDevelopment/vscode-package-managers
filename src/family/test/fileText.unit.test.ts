import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  constants,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  readBytesUpTo,
  readTextIfPresent,
  readTextUpTo,
  UnreadableFileError,
} from '../extension/fileText';
import { linkOrSkip } from './support/links';

describe('readTextUpTo', () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'family-text-'));
  });

  afterEach(() => {
    rmSync(folder, { force: true, recursive: true });
  });

  it('reads a file that is within the limit as it is', async () => {
    writeFileSync(path.join(folder, 'a'), 'name = "a"\n');

    assert.equal(await readTextUpTo(path.join(folder, 'a'), 100), 'name = "a"\n');
  });

  it('reads no more than one byte past the limit of a file that is larger', async () => {
    writeFileSync(path.join(folder, 'big'), 'x'.repeat(10_000));

    assert.equal((await readTextUpTo(path.join(folder, 'big'), 100))?.length, 101);
  });

  // Text of characters that take two to four bytes each, cut at a bound in bytes, decodes to fewer
  // characters than the bound, and a caller that refuses only longer text would parse a prefix as
  // the whole file. The bound is in bytes, and a file over it is handed back too long.
  it('hands back text longer than the limit for a file over it in bytes, though not in characters', async () => {
    // 50 three-byte characters: 150 bytes, 50 characters, then what a reader must not miss.
    writeFileSync(
      path.join(folder, 'wide'),
      `# ${'€'.repeat(50)}
[repositories.corp]
`,
    );

    const text = await readTextUpTo(path.join(folder, 'wide'), 100);

    assert.ok(text !== undefined && text.length > 100, `read ${String(text?.length)} characters`);
  });

  it('reads a file of multi-byte characters within the limit in bytes as it is', async () => {
    const wide = `# ${'€'.repeat(30)}
name = "é"
`;

    writeFileSync(path.join(folder, 'wide'), wide);

    assert.equal(await readTextUpTo(path.join(folder, 'wide'), 200), wide);
  });

  it('is undefined for a file that is not there, or a folder', async () => {
    assert.equal(await readTextUpTo(path.join(folder, 'missing'), 100), undefined);
    assert.equal(await readTextUpTo(folder, 100), undefined);
  });

  // Windows opens a folder and reports its size as 0, so it reads as an empty file; Linux refuses
  // to read a folder, which hides that. /dev/null has the same shape there: open, size 0, no bytes.
  (process.platform === 'win32' ? it.skip : it)(
    'is undefined for what is not a regular file, even when it opens and has no size',
    async () => {
      assert.equal(await readTextUpTo('/dev/null', 100), undefined);
    },
  );

  // A named pipe at a file's name, with nothing writing to it, held the read (and one of the host's
  // four file threads) until something wrote. It opens without waiting and is refused.
  (process.platform === 'win32' ? it.skip : it)(
    'refuses a named pipe at once, without waiting for something to write to it',
    async () => {
      const fifo = path.join(folder, 'pyproject.toml');

      execFileSync('mkfifo', [fifo]);

      try {
        const read = await Promise.race([
          readTextUpTo(fifo, 100).then((text) => ({ text })),
          new Promise<'waited'>((resolve) => setTimeout(() => resolve('waited'), 2000)),
        ]);

        assert.deepEqual(read, { text: undefined });
      } finally {
        // A read still waiting on the pipe is let go: opening its other end lets it finish.
        try {
          closeSync(openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK));
        } catch {
          // Nothing was waiting.
        }
      }
    },
  );

  // The size is checked once, and a file can be longer than it said (one that grows during the
  // read, or one whose size reads as 0, as Linux's /proc files do). What is read is bounded by the
  // bytes read, not by the size.
  (process.platform === 'linux' ? it : it.skip)(
    'reads to the bound and one byte past it, whatever size the file reports',
    async () => {
      assert.match((await readTextUpTo('/proc/self/status', 100_000)) ?? '', /^Name:/u);
      assert.ok(((await readTextUpTo('/proc/self/status', 5)) ?? '').length > 5);
    },
  );
});

// To a reader that cannot pass over what a file might say, something at its name that cannot be
// read is not the same as nothing there.
describe('readTextIfPresent', () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'family-present-'));
  });

  afterEach(() => {
    rmSync(folder, { force: true, recursive: true });
  });

  const refused = (pattern: RegExp) => (error: unknown) =>
    error instanceof UnreadableFileError &&
    pattern.test(error.message) &&
    !error.message.includes(folder);

  it('reads a file, and is undefined only when nothing is at the name', async () => {
    writeFileSync(path.join(folder, 'a'), 'name = "a"\n');
    writeFileSync(path.join(folder, 'file'), '');

    assert.equal(await readTextIfPresent(path.join(folder, 'a'), 100), 'name = "a"\n');
    assert.equal((await readTextIfPresent(path.join(folder, 'a'), 3))?.length, 4);
    assert.equal(await readTextIfPresent(path.join(folder, 'missing'), 100), undefined);
    assert.equal(await readTextIfPresent(path.join(folder, 'file', 'below'), 100), undefined);
  });

  it('refuses a folder, and a link to nothing, saying which without the path', async function () {
    mkdirSync(path.join(folder, 'config.toml'));
    linkOrSkip(this, path.join(folder, 'gone'), path.join(folder, 'dangling'));

    await assert.rejects(
      readTextIfPresent(path.join(folder, 'config.toml'), 100),
      refused(/folder/u),
    );
    await assert.rejects(readTextIfPresent(path.join(folder, 'dangling'), 100), refused(/link/u));
  });

  (process.platform === 'win32' ? it.skip : it)(
    'refuses a named pipe at once, and a device',
    async () => {
      const fifo = path.join(folder, 'config.toml');
      execFileSync('mkfifo', [fifo]);

      await assert.rejects(readTextIfPresent(fifo, 100), refused(/not a regular file/u));
      await assert.rejects(readTextIfPresent('/dev/null', 100), refused(/not a regular file/u));
    },
  );

  // Root reads any file whatever its mode, so this cannot be shown when the tests run as root.
  (process.platform === 'win32' || process.getuid?.() === 0 ? it.skip : it)(
    'refuses a file the user may not read',
    async () => {
      const locked = path.join(folder, 'config.toml');
      writeFileSync(locked, '[source.crates-io]\n');
      chmodSync(locked, 0o000);

      await assert.rejects(readTextIfPresent(locked, 100), refused(/permission/u));
    },
  );
});

describe('readBytesUpTo', () => {
  // The one bounded read every reader and the writer share.
  (process.platform === 'linux' ? it : it.skip)(
    'stops one byte past the bound, though the size the file reports is 0',
    async () => {
      const handle = await open('/proc/self/status', 'r');

      try {
        assert.equal((await readBytesUpTo(handle, 10, 0)).length, 11);
        assert.match((await readBytesUpTo(handle, 1_000_000, 0)).toString('utf8'), /^Name:/u);
      } finally {
        await handle.close();
      }
    },
  );
});
