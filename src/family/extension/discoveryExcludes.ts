/**
 * What every manager leaves out when it looks for projects, and how the user's own excludes are
 * added to it. `workspace.findFiles` takes one exclude glob, and passing one replaces VS Code's
 * defaults, so `files.exclude` would be dropped and `search.exclude` was never used: both are read
 * here and folded into that one glob.
 */

/**
 * Folders no manager reads a project from: version control, JavaScript's installed packages (which
 * hold manifests of every ecosystem's tooling), and the copy of VS Code an extension's tests
 * download, which holds every built-in extension's package.json.
 */
export const COMMON_EXCLUDED_FOLDERS: readonly string[] = ['.git', 'node_modules', '.vscode-test'];

/**
 * The most alternatives one of the user's patterns may expand to, and all of them together. A
 * workspace's own settings are read before trust, and `{a,b}{c,d}…` doubles with each group; a
 * pattern past the bound is left out, which leaves the project it would hide in view.
 */
const MAX_ALTERNATIVES_PER_PATTERN = 64;
const MAX_ALTERNATIVES = 1000;

/** The patterns a `files.exclude` or `search.exclude` value turns on. */
export function enabledExcludePatterns(setting: unknown): string[] {
  if (typeof setting !== 'object' || setting === null || Array.isArray(setting)) {
    return [];
  }

  // Only `true`: `false` turns a default back off, and `{ "when": … }` depends on a sibling file,
  // which one glob cannot ask about.
  return Object.entries(setting as Record<string, unknown>)
    .filter(([pattern, value]) => value === true && pattern.trim() !== '')
    .map(([pattern]) => pattern);
}

/**
 * A pattern as the plain alternatives it stands for, so it can sit in one `{…,…}` group, which takes
 * no group inside it. Undefined when it cannot: a comma outside a group would split it, an unpaired
 * brace would end the group early, and too many alternatives would be a cost the user did not ask
 * for.
 */
export function plainAlternatives(pattern: string): string[] | undefined {
  const open = pattern.indexOf('{');

  if (open < 0) {
    return pattern.includes(',') || pattern.includes('}') ? undefined : [pattern];
  }

  const close = matchingBrace(pattern, open);

  if (close === undefined) {
    return undefined;
  }

  const before = pattern.slice(0, open);

  if (before.includes(',') || before.includes('}')) {
    return undefined;
  }

  const rests = plainAlternatives(pattern.slice(close + 1));

  if (rests === undefined) {
    return undefined;
  }

  const results: string[] = [];

  for (const choice of topLevelChoices(pattern.slice(open + 1, close))) {
    const expanded = plainAlternatives(choice);

    if (expanded === undefined) {
      return undefined;
    }

    for (const middle of expanded) {
      for (const rest of rests) {
        results.push(`${before}${middle}${rest}`);

        if (results.length > MAX_ALTERNATIVES_PER_PATTERN) {
          return undefined;
        }
      }
    }
  }

  return results;
}

function matchingBrace(pattern: string, open: number): number | undefined {
  let depth = 0;

  for (let at = open; at < pattern.length; at += 1) {
    if (pattern[at] === '{') {
      depth += 1;
    } else if (pattern[at] === '}') {
      depth -= 1;

      if (depth === 0) {
        return at;
      }
    }
  }

  return undefined;
}

/** The choices of a group's inside, split at the commas that are not in a group of their own. */
function topLevelChoices(inside: string): string[] {
  const choices: string[] = [];
  let depth = 0;
  let start = 0;

  for (let at = 0; at < inside.length; at += 1) {
    if (inside[at] === '{') {
      depth += 1;
    } else if (inside[at] === '}') {
      depth -= 1;
    } else if (inside[at] === ',' && depth === 0) {
      choices.push(inside.slice(start, at));
      start = at + 1;
    }
  }

  choices.push(inside.slice(start));
  return choices;
}

export interface ExcludeGlob {
  /** The one glob to pass to `workspace.findFiles`. */
  readonly glob: string;
  /** The user's patterns that could not be put in it, so are not applied. */
  readonly skipped: readonly string[];
}

/**
 * One glob that leaves out the common folders, the manager's own and whatever the user's patterns
 * leave out. Each folder is an alternative of its own, at any depth and with all it holds, because
 * the group cannot hold a group of folder names.
 */
export function excludeGlob(
  ownFolders: readonly string[],
  userPatterns: readonly string[] = [],
): ExcludeGlob {
  const alternatives = new Set(
    [...COMMON_EXCLUDED_FOLDERS, ...ownFolders].map((folder) => `**/${folder}/**`),
  );
  const skipped: string[] = [];

  for (const pattern of userPatterns) {
    const plain = plainAlternatives(pattern);

    if (plain === undefined || alternatives.size + plain.length > MAX_ALTERNATIVES) {
      skipped.push(pattern);
      continue;
    }

    for (const alternative of plain) {
      alternatives.add(alternative);
    }
  }

  return { glob: `{${[...alternatives].join(',')}}`, skipped };
}
