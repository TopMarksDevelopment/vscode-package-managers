import { realpath } from 'node:fs/promises';
import path from 'node:path';

import { readTextIfPresent } from '../../../../src/family/extension/fileText';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import { parseToml, stringOf, tableOf } from './toml';

/** A toolchain file is a line or a short table; anything longer is not one rustup is given. */
const MAX_TOOLCHAIN_FILE = 64 * 1024;

/**
 * A toolchain named by its channel, with an optional date and host (`stable`, `1.97.0`,
 * `nightly-2026-01-01`, `stable-x86_64-pc-windows-msvc`), or a custom one the user linked: letters,
 * digits, `.`, `_`, `+` and `-` only, so never a path.
 */
const TOOLCHAIN_NAME = /^[A-Za-z0-9._+-]+$/u;

/** The two names rustup reads, the legacy one first, as rustup prefers it when both are there. */
const FILES = ['rust-toolchain', 'rust-toolchain.toml'] as const;

/**
 * `cargo` on the `PATH` is usually rustup's shim, which takes the toolchain from the nearest
 * folder, the one Cargo runs in or any above it, that holds `rust-toolchain` or
 * `rust-toolchain.toml`. Such a file can name a toolchain by an absolute path (`[toolchain] path`,
 * or a legacy file whose text is the path), and the shim then starts that folder's `cargo`,
 * whatever `RUSTUP_AUTO_INSTALL` says; a repository can commit one. Why nothing is run, or
 * undefined: both files of the nearest folder that holds one are read, so this refuses a little
 * more than rustup reads (it uses the legacy file when both are there), and a file that cannot be
 * read or understood is refused too. A channel name is let through: with automatic installs off,
 * rustup runs only a toolchain the user installed or linked. The walk is made from the folder as
 * named and from its real path.
 */
export async function toolchainFileRefusal(
  directory: string,
  read: (location: string, max: number) => Promise<string | undefined> = readTextIfPresent,
): Promise<string | undefined> {
  // Rustup walks up from the real folder it runs in, and the project may be known by a name that
  // goes through a link: both are walked, and either one's file refuses.
  const named = path.resolve(directory);
  const real = await realpath(named).catch(() => named);

  for (const start of new Set([named, real])) {
    const refusal = await nearestRefusal(start, read);

    if (refusal !== undefined) {
      return refusal;
    }
  }

  return undefined;
}

/** The refusal for the nearest folder at or above `start` that holds a toolchain file. */
async function nearestRefusal(
  start: string,
  read: (location: string, max: number) => Promise<string | undefined>,
): Promise<string | undefined> {
  for (let current = start; ; current = path.dirname(current)) {
    let found = false;

    for (const name of FILES) {
      const location = path.join(current, name);
      let text: string | undefined;

      try {
        text = await read(location, MAX_TOOLCHAIN_FILE);
      } catch (error) {
        return `${location} could not be read (${toErrorMessage(error)}), and rustup reads it to choose which Cargo to start.`;
      }

      if (text === undefined) {
        continue;
      }

      found = true;

      const problem = judge(text);

      if (problem !== undefined) {
        return problem === 'path'
          ? `${location} names a Rust toolchain by its path, and rustup would start the Cargo in that folder, which the project chose. Remove the file's path, or change the project in a terminal.`
          : `${location} could not be read as a toolchain file (${problem}), and rustup reads it to choose which Cargo to start.`;
      }
    }

    if (found || path.dirname(current) === current) {
      return undefined;
    }
  }
}

/** `'path'` for a toolchain named by path, a reason the text is not understood, or undefined. */
function judge(text: string): string | undefined {
  // `trim` takes a byte-order mark off too.
  const line = text.trim();

  if (TOOLCHAIN_NAME.test(line)) {
    return undefined;
  }

  // A legacy file holds a name or a path; a path is anything with a separator or a drive.
  if (!line.includes('\n') && !line.includes('=') && !line.startsWith('[')) {
    return /[\\/:]/u.test(line) ? 'path' : 'it is not a toolchain name';
  }

  let toolchain;

  try {
    toolchain = tableOf(parseToml(line, MAX_TOOLCHAIN_FILE), 'toolchain');
  } catch (error) {
    return toErrorMessage(error);
  }

  if (toolchain === undefined) {
    return 'it has no [toolchain] table';
  }

  if (Object.hasOwn(toolchain, 'path')) {
    return 'path';
  }

  const channel = stringOf(toolchain, 'channel');

  if (channel !== undefined && !TOOLCHAIN_NAME.test(channel)) {
    return /[\\/:]/u.test(channel) ? 'path' : 'its channel is not a toolchain name';
  }

  return undefined;
}
