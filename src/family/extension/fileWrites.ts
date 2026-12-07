import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { namesInBrief } from '../text';
import { readBytesUpTo } from './fileText';
import { isSymbolicLink } from './symbolicLink';
import { isInsideWorkspaceFolder } from './workspaceFolder';

/**
 * Writing a file a manager's own editor changed (Cargo's `tomlEdit.ts`, Maven's `pomEdit.ts`,
 * NuGet's `projectEditor.ts` and JavaScript's `npmrcEdit.ts`), under the family rule for
 * such an editor: only inside a workspace folder once every link is resolved, never through a link,
 * never over unsaved editor changes, and every file put back when a change fails.
 */

/**
 * Whether two paths name one file, as far as the names say: Windows and macOS (by default) do not
 * tell case apart, so an editor holding `cargo.toml` unsaved is holding `Cargo.toml`.
 */
export function samePath(
  left: string,
  right: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const fold = (value: string): string => {
    const resolved = path.resolve(value);
    return platform === 'win32' || platform === 'darwin' ? resolved.toLowerCase() : resolved;
  };

  return fold(left) === fold(right);
}

/** Why a file may not be written, or undefined. The reason never names a path outside the workspace. */
export async function writeRefusal(
  fsPath: string,
  workspaceFolders: readonly string[],
  hasUnsavedChanges: (fsPath: string) => boolean,
): Promise<string | undefined> {
  if (await isSymbolicLink(fsPath)) {
    return `${path.basename(fsPath)} is a symbolic link, so nothing is written to it. Edit the file it points at.`;
  }

  if (!(await isInsideWorkspaceFolder(fsPath, workspaceFolders))) {
    return `${path.basename(fsPath)} is not inside a workspace folder once links are followed, so this view does not write it.`;
  }

  if (hasUnsavedChanges(fsPath)) {
    return `${path.basename(fsPath)} has unsaved changes. Save or revert them first.`;
  }

  return undefined;
}

/**
 * Opening to read without waiting: a named pipe planted at a file's name would otherwise block the
 * open until something writes to it. It is then refused as not a file. Windows has no such flag.
 */
const OPEN_TO_READ = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);

/**
 * A file's text, only when it is UTF-8 that writes back as the same bytes (a byte-order mark is
 * kept); undefined when there is no such file. A file larger than the reader takes is refused.
 */
export async function readEditableText(
  fsPath: string,
  maxCharacters: number,
): Promise<string | undefined> {
  let bytes: Buffer;

  try {
    const handle = await open(fsPath, OPEN_TO_READ);

    try {
      const stats = await handle.stat();

      if (!stats.isFile()) {
        throw new Error(`${path.basename(fsPath)} is not a file.`);
      }

      // At most four bytes a character; read by the bytes read, not the size.
      bytes = await readBytesUpTo(handle, maxCharacters * 4, stats.size);

      if (bytes.length > maxCharacters * 4) {
        throw new Error(`${path.basename(fsPath)} is too large to edit here.`);
      }
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }

    throw error;
  }

  let text: string;

  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`${path.basename(fsPath)} is not UTF-8, so it is not edited here.`);
  }

  if (text.length > maxCharacters) {
    throw new Error(`${path.basename(fsPath)} is too large to edit here.`);
  }

  return text;
}

/**
 * The largest file a transaction keeps a copy of. A lock or manifest is far smaller; the bound
 * stops a file planted at such a name from being read whole into memory.
 */
export const MAX_KEPT_BYTES = 64 * 1024 * 1024;

interface Kept {
  readonly bytes: Buffer | undefined;
  readonly fsPath: string;
}

/**
 * The files one change writes, or lets a tool write (as Cargo writes `Cargo.lock`), kept as they
 * were so a failure can put each back: its bytes, or its absence, and a folder the change created.
 */
export class FileTransaction {
  private readonly kept: Kept[] = [];
  private readonly folders: string[] = [];
  private readonly maxKeptBytes: number;

  /** `maxKeptBytes` is lowered only by tests. */
  public constructor(options: { readonly maxKeptBytes?: number } = {}) {
    this.maxKeptBytes = options.maxKeptBytes ?? MAX_KEPT_BYTES;
  }

  /** Remembers a file as it is now, once; later calls for it keep the first copy. */
  public async keep(fsPath: string): Promise<void> {
    if (this.kept.some((entry) => entry.fsPath === fsPath)) {
      return;
    }

    this.kept.push({ bytes: await readKept(fsPath, this.maxKeptBytes), fsPath });
  }

  /**
   * Writes a whole file through a temporary file and a rename. Text is written as UTF-8; bytes are
   * written as given, for a caller that keeps a file's own encoding (NuGet's UTF-16 project files).
   * One missing folder level is made (Cargo's `.cargo/`), and removed again by `restore`; two
   * missing levels fail.
   */
  public async write(fsPath: string, data: string | Uint8Array): Promise<void> {
    await this.keep(fsPath);
    const folder = path.dirname(fsPath);

    if (!(await exists(folder))) {
      await mkdir(folder);
      this.folders.push(folder);
    }

    await replaceFile(fsPath, data);
  }

  /** Puts every kept file back, the last first, and removes the folders it made if empty. */
  public async restore(): Promise<void> {
    const failures: string[] = [];

    for (const entry of [...this.kept].reverse()) {
      try {
        if (entry.bytes === undefined) {
          await rm(entry.fsPath, { force: true });
        } else {
          await replaceFile(entry.fsPath, entry.bytes);
        }
      } catch {
        failures.push(path.basename(entry.fsPath));
      }
    }

    for (const folder of [...this.folders].reverse()) {
      await rmdir(folder).catch(() => undefined);
    }

    if (failures.length > 0) {
      throw new Error(`${namesInBrief(failures)} could not be put back as it was.`);
    }
  }
}

/**
 * A file's bytes as `keep` holds them, or undefined when there is none. A link is refused, not
 * read: `restore` writes back what was read, so reading through a link would put a copy of its
 * target, perhaps a file of the user's outside the workspace, into the workspace. `O_NOFOLLOW`
 * closes the gap between the check and the read where the system has it (not Windows).
 */
async function readKept(fsPath: string, maxBytes: number): Promise<Buffer | undefined> {
  const name = path.basename(fsPath);
  let handle: Awaited<ReturnType<typeof open>>;

  try {
    if ((await lstat(fsPath)).isSymbolicLink()) {
      throw new Error(`${name} is a symbolic link, so this view changes nothing beside it.`);
    }

    handle = await open(fsPath, OPEN_TO_READ | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;

    if (code === 'ENOENT') {
      return undefined;
    }

    if (code === 'ELOOP') {
      throw new Error(`${name} is a symbolic link, so this view changes nothing beside it.`, {
        cause: error,
      });
    }

    throw error;
  }

  try {
    const stats = await handle.stat();

    if (!stats.isFile()) {
      throw new Error(`${name} is not a file, so this view changes nothing beside it.`);
    }

    // By the bytes read, not the size, which a file growing during the read outruns.
    const bytes = await readBytesUpTo(handle, maxBytes, stats.size);

    if (bytes.length > maxBytes) {
      throw new Error(`${name} is too large to keep a copy of, so this view changes nothing.`);
    }

    return bytes;
  } finally {
    await handle.close();
  }
}

/**
 * Writes a whole file beside it and renames it into place. A rename replaces whatever is at the
 * name, a link included, where a write would follow a link swapped in after the checks; and a
 * crash part-way leaves the old file, not half of the new one. The old file's mode is kept.
 */
async function replaceFile(fsPath: string, data: string | Uint8Array): Promise<void> {
  const temporary = path.join(
    path.dirname(fsPath),
    `.${path.basename(fsPath)}.${randomBytes(6).toString('hex')}.tmp`,
  );
  const mode = await stat(fsPath).then(
    (stats) => stats.mode & 0o7777,
    () => undefined,
  );

  try {
    await writeFile(temporary, data, { flag: 'wx' });

    if (mode !== undefined) {
      await chmod(temporary, mode);
    }

    await rename(temporary, fsPath);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

async function exists(fsPath: string): Promise<boolean> {
  try {
    await lstat(fsPath);
    return true;
  } catch {
    return false;
  }
}
