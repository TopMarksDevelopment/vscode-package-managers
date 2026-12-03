import { isValidModulePath, isValidVersion } from '../shared/names';
import type { Statement } from './goSyntax';
import { GoReadError, readStatements } from './goSyntax';

export { GoReadError } from './goSyntax';

/** A `go.mod` or `go.work` longer than this is not read; real ones are a few kilobytes. */
export const MAX_GO_MOD_CHARACTERS = 2_000_000;

export const MAX_REQUIREMENTS = 5000;
export const MAX_REPLACEMENTS = 1000;
const MAX_EXCLUSIONS = 1000;
const MAX_RETRACTIONS = 1000;
export const MAX_UNKNOWN = 10;
export const MAX_TEXT = 500;

/** `1.21`, `1.21.0`, `1.21rc1`: the language version, as Go's own pattern has it. */
export const GO_VERSION =
  /^[1-9]\d{0,5}\.(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5}))?(?:(?:rc|beta|alpha)\d{1,6})?$/u;
export const TOOLCHAIN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/u;
/** A replacement that is a folder is rooted, or starts with `.` or `..`, as Go requires. */
const FOLDER = /^(?:\.\.?(?:[\\/]|$)|\/|[A-Za-z]:[\\/])/u;

export interface GoRequirement {
  readonly indirect: boolean;
  readonly line: number;
  readonly path: string;
  readonly version: string;
}

/**
 * What a module is replaced with. A folder's path is never kept: it is the repository's text, it
 * can say anything, and nothing here may open it.
 */
export type GoReplacementTarget =
  | { readonly kind: 'folder' }
  | { readonly kind: 'module'; readonly path: string; readonly version: string };

export interface GoReplacement {
  readonly line: number;
  readonly path: string;
  readonly to: GoReplacementTarget;
  /** Absent when every version of the module is replaced. */
  readonly version?: string;
}

export interface GoExclusion {
  readonly path: string;
  readonly version: string;
}

/** A retracted range of this module's own versions, `low` to `high` inclusive. */
export interface GoRetraction {
  readonly high: string;
  readonly low: string;
  readonly rationale?: string;
}

export interface GoMod {
  /** The paragraph beginning `Deprecated:` above the `module` line, cut to a length. */
  readonly deprecated?: string;
  readonly excludes: readonly GoExclusion[];
  readonly goVersion?: string;
  readonly modulePath: string;
  readonly replaces: readonly GoReplacement[];
  readonly requires: readonly GoRequirement[];
  readonly retracts: readonly GoRetraction[];
  readonly toolchain?: string;
  /** Directives this view does not know (a newer Go's), by name. They are read past. */
  readonly unknownDirectives: readonly string[];
}

/**
 * Reads a `go.mod` as Go does (`go mod edit -json` is the oracle in the tests), keeping only
 * names, versions and what a version means. Every path and version is checked before it is kept,
 * and a file Go would refuse is refused with the line, never guessed at. Directives that name no
 * requirement (`godebug`, `tool`, `ignore`) are read past, and so are ones a newer Go may add,
 * which are named.
 */
export function parseGoMod(text: string): GoMod {
  if (text.length > MAX_GO_MOD_CHARACTERS) {
    throw new GoReadError(`it is longer than ${String(MAX_GO_MOD_CHARACTERS)} characters`);
  }

  const requires: GoRequirement[] = [];
  const replaces: GoReplacement[] = [];
  const excludes: GoExclusion[] = [];
  const retracts: GoRetraction[] = [];
  const unknown = new Set<string>();
  let modulePath: string | undefined;
  let deprecated: string | undefined;
  let goVersion: string | undefined;
  let toolchain: string | undefined;

  for (const entry of readStatements(text)) {
    switch (entry.verb) {
      case 'module':
        if (modulePath !== undefined) {
          throw once(entry, 'module');
        }

        modulePath = onePath(entry);
        deprecated = deprecation(entry.before);
        break;
      case 'go':
        if (goVersion !== undefined) {
          throw once(entry, 'go');
        }

        goVersion = oneWord(entry, GO_VERSION, 'a Go version');
        break;
      case 'toolchain':
        if (toolchain !== undefined) {
          throw once(entry, 'toolchain');
        }

        toolchain = oneWord(entry, TOOLCHAIN, 'a toolchain');
        break;
      case 'require':
        push(requires, requirement(entry), MAX_REQUIREMENTS, 'requirements');
        break;
      case 'exclude':
        push(excludes, exclusion(entry), MAX_EXCLUSIONS, 'exclusions');
        break;
      case 'replace':
        push(replaces, readReplacement(entry), MAX_REPLACEMENTS, 'replacements');
        break;
      case 'retract':
        push(retracts, retraction(entry), MAX_RETRACTIONS, 'retractions');
        break;
      case 'godebug':
      case 'tool':
      case 'ignore':
        break;
      default:
        if (unknown.size < MAX_UNKNOWN && isNameable(entry.verb)) {
          unknown.add(entry.verb);
        }
    }
  }

  if (modulePath === undefined) {
    throw new GoReadError('it has no module directive');
  }

  return {
    excludes,
    modulePath,
    replaces,
    requires,
    retracts,
    unknownDirectives: [...unknown].sort(),
    ...(deprecated === undefined ? {} : { deprecated }),
    ...(goVersion === undefined ? {} : { goVersion }),
    ...(toolchain === undefined ? {} : { toolchain }),
  };
}

function requirement(entry: Statement): GoRequirement {
  const [path, version] = exactly(entry, 2, 'require module/path v1.2.3');

  return {
    indirect: isIndirect(entry.suffix),
    line: entry.line,
    path: modulePathOf(entry, path ?? ''),
    version: versionOf(entry, version ?? ''),
  };
}

function exclusion(entry: Statement): GoExclusion {
  const [path, version] = exactly(entry, 2, 'exclude module/path v1.2.3');

  return { path: modulePathOf(entry, path ?? ''), version: versionOf(entry, version ?? '') };
}

/** A `replace` directive of a `go.mod` or a `go.work`. */
export function readReplacement(entry: Statement): GoReplacement {
  const arrow = entry.args.indexOf('=>');
  const left = arrow === -1 ? [] : entry.args.slice(0, arrow);
  const right = arrow === -1 ? [] : entry.args.slice(arrow + 1);

  if ((left.length !== 1 && left.length !== 2) || (right.length !== 1 && right.length !== 2)) {
    throw usage(entry, 'replace module/path [v1.2.3] => other/module v1.4.5 | ../local/directory');
  }

  const path = modulePathOf(entry, left[0] ?? '');
  const version = left[1];
  const target = right[0] ?? '';
  const targetVersion = right[1];
  const oldVersion = version === undefined ? {} : { version: versionOf(entry, version) };

  if (targetVersion === undefined) {
    if (!FOLDER.test(target)) {
      throw new GoReadError(
        `line ${String(entry.line)}: a replacement without a version must be a folder that starts with ./, ../ or is rooted`,
      );
    }

    return { line: entry.line, path, to: { kind: 'folder' }, ...oldVersion };
  }

  return {
    line: entry.line,
    path,
    to: {
      kind: 'module',
      path: modulePathOf(entry, target),
      version: versionOf(entry, targetVersion),
    },
    ...oldVersion,
  };
}

function retraction(entry: Statement): GoRetraction {
  const rationale = entry.suffix?.trim().slice(0, MAX_TEXT);
  const rationaleField = rationale ? { rationale } : {};
  const [first, second, third, fourth, fifth] = entry.args;

  if (entry.args.length === 1) {
    const version = versionOf(entry, first ?? '');
    return { high: version, low: version, ...rationaleField };
  }

  if (entry.args.length === 5 && first === '[' && third === ',' && fifth === ']') {
    return {
      high: versionOf(entry, fourth ?? ''),
      low: versionOf(entry, second ?? ''),
      ...rationaleField,
    };
  }

  throw usage(entry, 'retract v1.2.3 | retract [v1.2.3, v1.4.5]');
}

function onePath(entry: Statement): string {
  const [path] = exactly(entry, 1, 'module module/path');
  return modulePathOf(entry, path ?? '');
}

export function oneWord(entry: Statement, pattern: RegExp, what: string): string {
  const [word = ''] = exactly(entry, 1, `${entry.verb} <${what}>`);

  if (!pattern.test(word)) {
    throw new GoReadError(`line ${String(entry.line)}: "${word.slice(0, 40)}" is not ${what}`);
  }

  return word;
}

/** The words of a directive, which must be exactly `count`; each is read with `?? ''`. */
function exactly(entry: Statement, count: number, usageText: string): readonly string[] {
  if (entry.args.length !== count) {
    throw usage(entry, usageText);
  }

  return entry.args;
}

function modulePathOf(entry: Statement, path: string): string {
  if (!isValidModulePath(path)) {
    throw new GoReadError(
      `line ${String(entry.line)}: "${path.slice(0, 64)}" is not a module path`,
    );
  }

  return path;
}

function versionOf(entry: Statement, version: string): string {
  if (!isValidVersion(version)) {
    throw new GoReadError(
      `line ${String(entry.line)}: "${version.slice(0, 64)}" is not a version (it must be like v1.2.3)`,
    );
  }

  return version;
}

function usage(entry: Statement, form: string): GoReadError {
  return new GoReadError(`line ${String(entry.line)}: usage: ${form}`);
}

export function once(entry: Statement, verb: string): GoReadError {
  return new GoReadError(`line ${String(entry.line)}: ${verb} appears more than once`);
}

export function push<Item>(list: Item[], item: Item, limit: number, what: string): void {
  if (list.length >= limit) {
    throw new GoReadError(`it has more than ${String(limit)} ${what}`);
  }

  list.push(item);
}

/** Go's rule: the comment is `indirect`, or begins `indirect;`. */
function isIndirect(suffix: string | undefined): boolean {
  if (suffix === undefined) {
    return false;
  }

  const words = suffix.trim().split(/\s+/u);
  return (
    (words.length === 1 && words[0] === 'indirect') ||
    (words.length > 1 && words[0] === 'indirect;')
  );
}

/** A directive name that can be shown: short, and nothing that is not a plain word. */
export function isNameable(verb: string): boolean {
  return /^[a-z][a-z0-9_-]{0,31}$/u.test(verb);
}

/**
 * The paragraph that begins `Deprecated:` in the comment block directly above the `module` line.
 * (Go also folds a comment after the path into the text; that is not read.)
 */
function deprecation(before: readonly string[]): string | undefined {
  const paragraphs: string[][] = [[]];

  for (const line of before) {
    const text = line.trim();

    if (text === '') {
      paragraphs.push([]);
    } else {
      paragraphs[paragraphs.length - 1]?.push(text);
    }
  }

  const found = paragraphs.find((paragraph) => paragraph[0]?.startsWith('Deprecated:'));

  return found
    ? found.join(' ').slice('Deprecated:'.length).trim().slice(0, MAX_TEXT) || undefined
    : undefined;
}
