import { globMatches } from '../../../../src/family/extension/glob';

const MAX_PATTERN = 1024;

/**
 * Whether a uv workspace's `members` pattern names a folder, segment by segment: `*` is any run
 * within one segment and `**` any number of whole segments; `?` and `[…]` are read as themselves.
 * The table is filled once, so the time is at most the product of the two, whatever a repository
 * wrote. This is the Cargo manager's function of the same name, copied: two users, and the family
 * takes what a third proves ([the extraction rule](docs/architecture/package-manager-family.md)).
 */
export function memberPatternMatches(pattern: string, folder: string): boolean {
  if (pattern.length > MAX_PATTERN) {
    return false;
  }

  const want = segmentsOf(pattern);
  const have = segmentsOf(folder);
  // matches[i][j]: the first i segments of the pattern cover the first j of the folder.
  let previous = Array.from({ length: have.length + 1 }, (_, j) => j === 0);

  for (const part of want) {
    const current = Array.from({ length: have.length + 1 }, () => false);

    for (let j = 0; j <= have.length; j += 1) {
      current[j] =
        part === '**'
          ? Boolean(previous[j]) || (j > 0 && Boolean(current[j - 1]))
          : j > 0 && Boolean(previous[j - 1]) && globMatches(part, have[j - 1] ?? '');
    }

    previous = current;
  }

  return Boolean(previous[have.length]);
}

/**
 * Whether a uv workspace's `exclude` pattern leaves a member out. uv 0.11.32 matches the pattern
 * against the member's own folder and nothing else (`is_excluded_from_workspace`, read in its
 * source), so a folder under an excluded one is still a member when a `members` pattern names it.
 * Cargo's rule, which excludes what is under the folder too, is the Cargo manager's own. `glob`'s
 * `*` also crosses a `/` when uv matches a whole path; this one does not, so it leaves out less
 * than uv, and the view counts more members, which is the safe side.
 */
export function uvExcludePatternMatches(pattern: string, folder: string): boolean {
  return memberPatternMatches(pattern, folder);
}

/** `packages/a` for a folder under the root, `''` for the root, undefined for one outside it. */
export function relativeFolder(root: string, folder: string): string | undefined {
  if (folder === root) {
    return '';
  }

  return folder.startsWith(`${root}/`) ? folder.slice(root.length + 1) : undefined;
}

/**
 * The parts of a path or a pattern, without empty parts and `.`. A `\\` separates parts only on
 * Windows: elsewhere it is a letter of a name for uv's `glob`, which cuts at the platform's own
 * separator.
 */
export function segmentsOf(path: string, windows = process.platform === 'win32'): string[] {
  return path
    .split(windows ? /[\\/]/u : /\//u)
    .filter((segment) => segment !== '' && segment !== '.');
}

/**
 * The first of a root's `members` and `exclude` patterns with a part that ends in a period or a
 * space, on Windows, where such a name is taken without them (`packages/extra.` opens
 * `packages/extra`), so uv may take a folder this view's matching and Node.js's `stat` do not. Only
 * on Windows: elsewhere the name is read as it is written. `.` and `..` are not such parts.
 */
export function windowsTrimmedPattern(
  patterns: readonly string[],
  windows = process.platform === 'win32',
): string | undefined {
  return windows
    ? patterns.find((pattern) =>
        segmentsOf(pattern, true).some((part) => part !== '..' && /[. ]$/u.test(part)),
      )
    : undefined;
}
