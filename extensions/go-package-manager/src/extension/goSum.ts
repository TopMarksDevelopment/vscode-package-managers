import { GoReadError } from './goSyntax';

/** Real ones are a few hundred kilobytes; a lock over this is not read. */
export const MAX_GO_SUM_CHARACTERS = 16_000_000;
/** One line per module version and per go.mod; more than any project has. */
export const MAX_GO_SUM_ENTRIES = 400_000;

const MAX_PATH = 512;
const MAX_VERSION = 160;
const SOURCE = 1;
const MODULE_FILE = 2;

export interface GoSum {
  /** How many hash lines the file holds. */
  readonly entries: number;
  /** Whether the file records the hash of this version's source, and of its go.mod. */
  readonly hashes: (
    path: string,
    version: string,
  ) => { readonly goMod: boolean; readonly source: boolean };
  /** Lines that were not `module version hash`, which Go would refuse and this view skips. */
  readonly skippedLines: number;
}

/**
 * Reads the hashes `go.sum` records, as one line each: `module version h1:…` for a version's
 * source and `module version/go.mod h1:…` for its `go.mod`. The hash itself is never kept or used,
 * only whether Go has one to check the module against, which is what its "missing go.sum entry"
 * error is about. Each line is looked at once.
 */
export function parseGoSum(text: string): GoSum {
  if (text.length > MAX_GO_SUM_CHARACTERS) {
    throw new GoReadError(`it is longer than ${String(MAX_GO_SUM_CHARACTERS)} characters`);
  }

  const recorded = new Map<string, number>();
  let skipped = 0;
  let entries = 0;
  let start = 0;

  while (start < text.length) {
    const next = text.indexOf('\n', start);
    const end = next === -1 ? text.length : next;
    const fields = text.slice(start, end).trim().split(/\s+/u);

    start = end + 1;

    if (fields.length === 1 && fields[0] === '') {
      continue;
    }

    const [path, tag, hash] = fields;

    if (
      fields.length !== 3 ||
      path === undefined ||
      tag === undefined ||
      hash === undefined ||
      !hash.startsWith('h1:') ||
      path.length > MAX_PATH ||
      tag.length > MAX_VERSION
    ) {
      skipped++;
      continue;
    }

    entries++;

    if (entries > MAX_GO_SUM_ENTRIES) {
      throw new GoReadError(`it has more than ${String(MAX_GO_SUM_ENTRIES)} lines`);
    }

    const isModuleFile = tag.endsWith('/go.mod');
    const version = isModuleFile ? tag.slice(0, -'/go.mod'.length) : tag;
    const key = `${path}\u0000${version}`;

    recorded.set(key, (recorded.get(key) ?? 0) | (isModuleFile ? MODULE_FILE : SOURCE));
  }

  return {
    entries,
    hashes: (path, version) => {
      const flags = recorded.get(`${path}\u0000${version}`) ?? 0;
      return { goMod: (flags & MODULE_FILE) !== 0, source: (flags & SOURCE) !== 0 };
    },
    skippedLines: skipped,
  };
}
