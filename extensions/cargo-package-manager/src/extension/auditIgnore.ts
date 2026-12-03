import path from 'node:path';

import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import { isInside } from '../../../../src/family/extension/workspaceFolder';
import { formatCount } from '../../../../src/family/text';
import type { ConfigFileReader } from './config';
import { MAX_CONFIG_CHARACTERS } from './config';
import { isTable, own, parseToml } from './toml';

/**
 * `cargo audit`'s ignore list (`[advisories] ignore = ["RUSTSEC-…"]` in `audit.toml`), read from
 * the workspace root's `.cargo/audit.toml`, or when there is none from `$CARGO_HOME/audit.toml`,
 * which is where cargo-audit's documentation says it looks; cargo-audit itself was not run. An advisory a team
 * chose to ignore is still shown, marked as ignored and by which file, and is not counted.
 */

/** More than any real list; the rest is not read, and that is said. */
const MAX_IDS = 1000;
/** An advisory id as RustSec, GitHub and OSV write them: letters, digits and dashes. */
const ADVISORY_ID = /^[A-Za-z][A-Za-z0-9]{0,15}-[A-Za-z0-9-]{1,48}$/u;

export interface AuditIgnores {
  /** Each id ignored, with the file that ignores it, as the view names it. */
  readonly ignored: ReadonlyMap<string, string>;
  readonly warnings: readonly string[];
}

/** The ids of one file's list, or why it was not read. Never repeats what an entry said. */
export function parseAuditToml(
  text: string,
):
  | { readonly ids: readonly string[]; readonly skipped: number; readonly truncated: boolean }
  | { readonly reason: string } {
  let advisories: unknown;

  try {
    advisories = own(parseToml(text, MAX_CONFIG_CHARACTERS), 'advisories');
  } catch (error) {
    return { reason: `it is not valid TOML (${toErrorMessage(error)})` };
  }

  if (advisories !== undefined && !isTable(advisories)) {
    return { reason: '[advisories] is not a table' };
  }

  const ignore = own(advisories, 'ignore');

  if (ignore === undefined) {
    return { ids: [], skipped: 0, truncated: false };
  }

  if (!Array.isArray(ignore)) {
    return { reason: '[advisories] ignore is not a list' };
  }

  const ids: string[] = [];
  let skipped = 0;

  for (const entry of ignore.slice(0, MAX_IDS)) {
    if (typeof entry === 'string' && ADVISORY_ID.test(entry)) {
      ids.push(entry);
    } else {
      skipped++;
    }
  }

  return { ids, skipped, truncated: ignore.length > MAX_IDS };
}

/**
 * The ignore lists that apply to a Cargo workspace (or lone package) whose root is `rootFolder`. A
 * workspace's own file is read only once the workspace is trusted, as its other configuration is.
 */
export async function readAuditIgnores(
  options: {
    readonly cargoHome: string | undefined;
    readonly files: ConfigFileReader;
    readonly relative: (location: string) => string;
    readonly trusted: boolean;
    readonly workspaceFolders: readonly string[];
  },
  rootFolder: string,
): Promise<AuditIgnores> {
  const ignored = new Map<string, string>();
  const warnings: string[] = [];
  const places = [
    { location: path.join(rootFolder, '.cargo', 'audit.toml'), user: false },
    ...(options.cargoHome === undefined
      ? []
      : [{ location: path.join(options.cargoHome, 'audit.toml'), user: true }]),
  ];

  let stop = false;

  for (const { location, user } of places) {
    if (stop) {
      break;
    }

    // By whole parts of the path: a folder named `..app` is inside, and its file waits for trust.
    const inside = options.workspaceFolders.some((folder) =>
      isInside(location, path.resolve(folder)),
    );
    let text: string | undefined;
    let unreadable: string | undefined;

    try {
      text = await options.files.readText(location, MAX_CONFIG_CHARACTERS);
    } catch (error) {
      unreadable = toErrorMessage(error);
    }

    if (text === undefined && unreadable === undefined) {
      continue;
    }

    // Only the first file found counts, whatever becomes of it (untrusted, unreadable): cargo-audit's
    // precedence was not seen, and joining the lists could ignore what `cargo audit` would report,
    // where using one at most can only count an advisory it would have ignored.
    stop = true;
    const label = user && !inside ? 'your own audit.toml' : options.relative(location);

    if (inside && !options.trusted) {
      warnings.push(
        `${label} is ignored until the workspace is trusted, so the advisories it ignores are shown and counted.`,
      );
      continue;
    }

    if (text === undefined) {
      warnings.push(`${label} was not read: it could not be (${String(unreadable)}).`);
      continue;
    }

    const parsed = parseAuditToml(text);

    if ('reason' in parsed) {
      warnings.push(`${label} was not read: ${parsed.reason}.`);
      continue;
    }

    for (const id of parsed.ids) {
      if (!ignored.has(id)) {
        ignored.set(id, label);
      }
    }

    if (parsed.skipped > 0) {
      warnings.push(
        `${formatCount(parsed.skipped, 'entry', 'entries')} in ${label} are not advisory ids, so they were not read.`,
      );
    }

    if (parsed.truncated) {
      warnings.push(
        `${label} lists more advisories than are read; only the first 1,000 are ignored here.`,
      );
    }
  }

  return { ignored, warnings };
}
