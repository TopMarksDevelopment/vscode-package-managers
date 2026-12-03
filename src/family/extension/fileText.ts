import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';

/** The least asked of the file at a time, as its reported size can be wrong. */
const CHUNK = 64 * 1024;

/**
 * A file's text, read to at most one byte past `maxCharacters`, so a file larger than a reader
 * allows is never read whole: the reader is handed text that is too long and refuses it, saying so.
 * The bound is in bytes. A file over it is handed back as text longer than `maxCharacters` whatever
 * its bytes would decode to, so every reader, which refuses only text that is too long, refuses it.
 * A file of two- to four-byte characters cut at the bound decodes to fewer characters than the
 * bound, and would otherwise be parsed as if it were whole. The bound is held by the bytes read,
 * not by the size the file reports when opened, which can be wrong or out of date. Undefined when
 * there is no such file, it is not a regular file, or it cannot be read.
 */
export async function readTextUpTo(
  fsPath: string,
  maxCharacters: number,
): Promise<string | undefined> {
  try {
    return await readTextIfPresent(fsPath, maxCharacters);
  } catch {
    return undefined;
  }
}

/**
 * Something is at a file's name and it cannot be read as a file: a folder, a pipe, a socket, a
 * device, a link to nothing, or a file the user may not read. The message says which, without the
 * path.
 */
export class UnreadableFileError extends Error {}

/**
 * As `readTextUpTo`, for a reader to which a file that is there but cannot be read is not the same
 * as no file, because what it might say cannot be passed over (Cargo's configuration): undefined
 * only when nothing is at the name, and `UnreadableFileError` for anything else that cannot be
 * read.
 */
export async function readTextIfPresent(
  fsPath: string,
  maxCharacters: number,
): Promise<string | undefined> {
  let handle;

  try {
    // Without waiting: a named pipe at a file's name would otherwise hold the open, and one of the
    // host's few file threads, until something wrote to it. Windows has no such flag, and `open`
    // there does not wait on a pipe.
    handle = await open(
      fsPath,
      process.platform === 'win32' ? 'r' : constants.O_RDONLY | constants.O_NONBLOCK,
    );
  } catch (error) {
    const code = codeOf(error);

    if (code === 'ENOENT' || code === 'ENOTDIR') {
      if (await isLink(fsPath)) {
        throw new UnreadableFileError('it is a link to nothing');
      }

      return undefined;
    }

    throw new UnreadableFileError(
      code === 'EACCES' || code === 'EPERM' ? 'permission was refused' : (code ?? 'an error'),
    );
  }

  try {
    const stats = await handle.stat();

    // Windows opens a folder for reading, where Linux and macOS refuse, so a folder named like a
    // file would otherwise be read as an empty one; a pipe, a socket or a device is no file either.
    if (!stats.isFile()) {
      throw new UnreadableFileError(
        stats.isDirectory() ? 'it is a folder' : 'it is not a regular file',
      );
    }

    const bytes = await readBytesUpTo(handle, maxCharacters, stats.size);

    // One character per byte, and never shorter than the bound allows: what the reader refuses.
    return bytes.length > maxCharacters
      ? bytes.toString('latin1')
      : new TextDecoder().decode(bytes);
  } catch (error) {
    throw error instanceof UnreadableFileError
      ? error
      : new UnreadableFileError(codeOf(error) ?? 'an error');
  } finally {
    await handle.close();
  }
}

async function isLink(fsPath: string): Promise<boolean> {
  try {
    return (await lstat(fsPath)).isSymbolicLink();
  } catch {
    return false;
  }
}

function codeOf(error: unknown): string | undefined {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined;
}

/**
 * An open file's bytes, to one byte past `maxBytes` or its end, whichever comes first: a result
 * longer than `maxBytes` means the file is over its bound. The bound is held by the bytes read, not
 * by `sizeHint`, the size the file reported when opened, which can be wrong or out of date: a file
 * that grows during the read, or a Linux /proc file, whose size reads as 0.
 */
export async function readBytesUpTo(
  handle: FileHandle,
  maxBytes: number,
  sizeHint: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;

  while (total <= maxBytes) {
    // As much as the size says is left, and one byte more to see the end; never past the bound.
    const chunk = Buffer.alloc(
      Math.min(maxBytes + 1 - total, Math.max(CHUNK, sizeHint + 1 - total)),
    );
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, total);

    if (bytesRead === 0) {
      break;
    }

    chunks.push(chunk.subarray(0, bytesRead));
    total += bytesRead;
  }

  return Buffer.concat(chunks, total);
}
