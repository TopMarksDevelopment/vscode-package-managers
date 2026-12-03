import type { Requirement } from './requirement';
import { MAX_REQUIREMENT, parseRequirement } from './requirement';

/** One requirement line the file names a package in. */
export interface RequirementEntry extends Requirement {
  /** The line carries `--hash` options, so pip checks what it downloads against them. */
  readonly hashed: boolean;
  /** The line the requirement starts on, counted from 1. */
  readonly line: number;
}

/**
 * What a requirements file says. The index options hold addresses as the file wrote them: they stay
 * in the host, are never shown beyond a host name, and can hold a user name and password, which is
 * dropped where they are read into something that is asked.
 */
export interface RequirementsFile {
  readonly entries: readonly RequirementEntry[];
  readonly extraIndexUrls: readonly string[];
  /** How many `--find-links` options there are: folders and flat pages, never asked. */
  readonly findLinks: number;
  /** How many `-r` and `-c` lines there are. They are named and never followed. */
  readonly includes: number;
  readonly indexUrl?: string;
  /**
   * The first line that could change which index pip asks and that this view did not read as such:
   * an index option it refused (a variable in it, say), one written in a form pip reads and this view
   * does not, or a `-r` or `-c` line, whose file may name an index and is not followed. With one,
   * the file's index is not known, so nothing in it is looked up. `reason` begins with the line.
   */
  readonly indexUnknown?: { readonly line: number; readonly reason: string };
  /** How many lines are a path, an address or an editable install: local, never looked up. */
  readonly local: number;
  /** `--no-index`: pip asks no index for this file, so neither does this view. */
  readonly noIndex: boolean;
  /** Lines that could not be read, each with the reason. */
  readonly unreadable: readonly { readonly line: number; readonly reason: string }[];
}

/** Text that is not a requirements file this view reads, with a message safe to show. */
export class RequirementsReadError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'RequirementsReadError';
  }
}

export const MAX_REQUIREMENTS_CHARACTERS = 2 * 1024 * 1024;
export const MAX_REQUIREMENTS_LINES = 5000;
const MAX_UNREADABLE = 50;
const MAX_INDEXES = 200;

/** Options that take a value, either after `=` or as the next word. */
const VALUE_OPTIONS = new Set([
  '-r',
  '--requirement',
  '-c',
  '--constraint',
  '-e',
  '--editable',
  '-i',
  '--index-url',
  '--extra-index-url',
  '-f',
  '--find-links',
  '--trusted-host',
  '--only-binary',
  '--no-binary',
  '--use-feature',
  '--config-settings',
  '--global-option',
]);

/** The long options whose value is an index, or that turn the index off. */
const INDEX_OPTIONS = ['--index-url', '--extra-index-url', '--no-index'] as const;
/** The long options that name another file, which pip reads as if it were part of this one. */
const INCLUDE_OPTIONS = ['--requirement', '--constraint'] as const;

const INCLUDE_NAMES: ReadonlySet<string> = new Set(['-r', '-c', ...INCLUDE_OPTIONS]);
/** The options whose value is an index's address. */
const INDEX_VALUES: ReadonlySet<string> = new Set(['-i', '--index-url', '--extra-index-url']);

/**
 * What a line that begins with `-` could do to the index, by pip's own reading of its name (seen
 * with pip 24.0): `-i`, `-r` and `-c` may have their value straight after them (`-ihttps://…`),
 * and a long option may be cut short to any start of its name (`--extra`, `--index`, `--no-i`).
 * `exact` is a name this view reads as written.
 */
function indexEffect(name: string): 'exact' | 'include' | 'index' | 'none' {
  if (
    name === '-i' ||
    (INDEX_OPTIONS as readonly string[]).includes(name) ||
    INCLUDE_NAMES.has(name)
  ) {
    return 'exact';
  }

  if (/^-[rc]/u.test(name) || INCLUDE_OPTIONS.some((option) => isAbbreviation(name, option))) {
    return 'include';
  }

  return /^-i/u.test(name) || INDEX_OPTIONS.some((option) => isAbbreviation(name, option))
    ? 'index'
    : 'none';
}

function isAbbreviation(name: string, option: string): boolean {
  return name.startsWith('--') && name.length > 2 && option.startsWith(name);
}

/** A line that is a file or an address rather than a name: `./lib`, `/abs`, `https://…`, `C:\…`. */
const PATH_OR_ADDRESS = /^(?:[./~\\]|[A-Za-z][A-Za-z0-9+.-]{0,31}:)/u;
const ARCHIVE = /\.(?:whl|zip|tar\.gz|tar\.bz2|tgz)$/iu;

/**
 * Reads a requirements file as pip's own reader cuts it: a backslash at the end of a line joins the
 * next, `#` after a space or at the start begins a comment, a line that starts with `-` is an option,
 * and the rest are requirements. Nothing a line names is opened, and `${VAR}` is never expanded: the
 * environment is the user's, and a line in a repository must not be able to move a value out of it.
 */
export function parseRequirementsFile(text: string): RequirementsFile {
  if (text.length > MAX_REQUIREMENTS_CHARACTERS) {
    throw new RequirementsReadError(
      `it is longer than ${String(MAX_REQUIREMENTS_CHARACTERS)} characters`,
    );
  }

  const physical = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split(/\r\n|\n|\r/u);

  if (physical.length > MAX_REQUIREMENTS_LINES) {
    throw new RequirementsReadError(`it has more than ${String(MAX_REQUIREMENTS_LINES)} lines`);
  }

  const entries: RequirementEntry[] = [];
  const unreadable: { line: number; reason: string }[] = [];
  const extraIndexUrls: string[] = [];
  let findLinks = 0;
  let includes = 0;
  let indexUrl: string | undefined;
  let indexUnknown: { line: number; reason: string } | undefined;
  let local = 0;
  let noIndex = false;

  const refuse = (line: number, reason: string): void => {
    if (unreadable.length < MAX_UNREADABLE) {
      unreadable.push({ line, reason });
    }
  };
  const unknown = (line: number, reason: string): void => {
    indexUnknown ??= { line, reason: `Line ${String(line)} ${reason}` };
  };
  const INCLUDED = 'names another file with -r or -c, which may name an index and is not followed.';

  /** What one option, read as written, names: an index, another file, a local folder. */
  const readOption = (line: number, name: string, value: string | undefined): void => {
    switch (name) {
      case '-r':
      case '--requirement':
      case '-c':
      case '--constraint':
        includes += 1;
        unknown(line, INCLUDED);
        break;
      case '-e':
      case '--editable':
        local += 1;
        break;
      case '-i':
      case '--index-url':
        indexUrl = value ?? indexUrl;
        break;
      case '--extra-index-url':
        if (value !== undefined && extraIndexUrls.length < MAX_INDEXES) {
          extraIndexUrls.push(value);
        }

        break;
      case '-f':
      case '--find-links':
        findLinks += 1;
        break;
      case '--no-index':
        noIndex = true;
        break;
      default:
        // Every other option changes how pip installs, not what the file names.
        break;
    }
  };

  for (const { line, text: logical } of logicalLines(physical)) {
    const refused =
      logical.length > MAX_REQUIREMENT
        ? 'The line is too long to be a requirement.'
        : logical.includes('\0')
          ? 'The line holds a NUL character.'
          : logical.includes('${')
            ? 'The line uses an environment variable, which this view does not expand.'
            : undefined;

    if (refused !== undefined) {
      refuse(line, refused);

      // An option this view refused may still be one pip reads, and pip reads every option of the
      // line: the index is then not known.
      if (logical.startsWith('-')) {
        const effects = optionsOf(logical).map(({ name }) =>
          INCLUDE_NAMES.has(name) ? 'include' : indexEffect(name),
        );

        if (effects.includes('include')) {
          unknown(line, INCLUDED);
        } else if (effects.some((effect) => effect !== 'none')) {
          unknown(
            line,
            `names an index in a way this view does not read: ${refused.charAt(0).toLowerCase()}${refused.slice(1)}`,
          );
        }
      }
    } else if (logical.startsWith('-')) {
      // Every option of the line, as pip reads them all, not only the first.
      for (const { name, uncertain, value } of optionsOf(logical)) {
        const effect = indexEffect(name);

        if (effect === 'include') {
          includes += 1;
          unknown(line, INCLUDED);
          continue;
        }

        if (effect === 'index') {
          unknown(line, 'is an index option written in a form this view does not read.');
          continue;
        }

        if (
          effect === 'exact' &&
          !INCLUDE_NAMES.has(name) &&
          (uncertain || (value === undefined && INDEX_VALUES.has(name)))
        ) {
          unknown(
            line,
            uncertain
              ? 'has an index option after an option cut short, so which word is its value is not read.'
              : 'has an index option with no address, which is not read.',
          );
          continue;
        }

        readOption(line, name, value);
      }
    } else {
      const cut = requirementPart(logical);

      // `name @ address` is a requirement whose address may end like an archive; a bare archive
      // name is a file, though its characters could all be a name's.
      const requirement =
        PATH_OR_ADDRESS.test(cut.text) || (!cut.text.includes('@') && ARCHIVE.test(cut.text))
          ? undefined
          : parseRequirement(cut.text);

      if (PATH_OR_ADDRESS.test(cut.text) || (!requirement && ARCHIVE.test(cut.text))) {
        local += 1;
      } else {
        if (requirement) {
          entries.push({ ...requirement, hashed: cut.hashed, line });
        } else {
          refuse(line, 'The line is not a requirement this view can read.');
        }
      }
    }
  }

  return {
    entries,
    extraIndexUrls,
    findLinks,
    includes,
    local,
    noIndex,
    unreadable,
    ...(indexUnknown === undefined ? {} : { indexUnknown }),
    ...(indexUrl === undefined ? {} : { indexUrl }),
  };
}

/** The lines with continuations joined and comments and blank lines dropped. */
function* logicalLines(
  physical: readonly string[],
): Generator<{ readonly line: number; readonly text: string }> {
  let pending: string[] = [];
  let start = 0;

  for (let index = 0; index < physical.length; index += 1) {
    const raw = physical[index] as string;

    if (pending.length === 0) {
      start = index + 1;
    }

    // pip joins before it strips comments, and a comment line does not continue a line.
    if (raw.endsWith('\\') && !/^\s*#/u.test(raw)) {
      pending.push(raw.slice(0, -1));
      continue;
    }

    pending.push(raw);

    const text = withoutComment(pending.join('')).trim();

    pending = [];

    if (text.length > 0) {
      yield { line: start, text };
    }
  }

  const rest = withoutComment(pending.join('')).trim();

  if (rest.length > 0) {
    yield { line: start, text: rest };
  }
}

/** A `#` begins a comment at the start of a line or after white space, as in pip. */
function withoutComment(line: string): string {
  for (let index = line.indexOf('#'); index !== -1; index = line.indexOf('#', index + 1)) {
    if (index === 0 || isSpace(line.charCodeAt(index - 1))) {
      return line.slice(0, index);
    }
  }

  return line;
}

function isSpace(code: number): boolean {
  return code === 32 || code === 9;
}

/**
 * Every option of a line that begins with `-`, as pip's parser reads the words of it (seen with pip
 * 24.0): an option that takes a value takes the word after it, whatever that word is, unless the
 * value follows an `=`; a word that is no option is passed over; quotes round a word are dropped.
 * Once an option cut short to the start of one that takes a value has been met, which later word is
 * a value cannot be told, and each later option is `uncertain`.
 */
function optionsOf(
  line: string,
): { readonly name: string; readonly uncertain: boolean; readonly value?: string }[] {
  const words = line
    .split(/[ \t]+/u)
    .filter((word) => word.length > 0)
    .map(unquoted);
  const options: { name: string; uncertain: boolean; value?: string }[] = [];
  let uncertain = false;

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] as string;

    if (!word.startsWith('-')) {
      continue;
    }

    const equals = word.indexOf('=');
    const name = equals === -1 ? word : word.slice(0, equals);
    const option: { name: string; uncertain: boolean; value?: string } = { name, uncertain };

    if (VALUE_OPTIONS.has(name)) {
      const value = equals === -1 ? words[(index += 1)] : word.slice(equals + 1);

      if (value !== undefined && value.length > 0) {
        option.value = unquoted(value);
      }
    } else if (
      equals === -1 &&
      name.startsWith('--') &&
      [...VALUE_OPTIONS].some((known) => isAbbreviation(name, known))
    ) {
      uncertain = true;
    }

    options.push(option);
  }

  return options;
}

function unquoted(word: string): string {
  const first = word.charAt(0);

  return word.length >= 2 && (first === '"' || first === "'") && word.endsWith(first)
    ? word.slice(1, -1)
    : word;
}

/** The requirement without the options pip allows after it (`--hash=…`). */
function requirementPart(line: string): { readonly hashed: boolean; readonly text: string } {
  for (let index = line.indexOf(' --'); index !== -1; index = line.indexOf(' --', index + 1)) {
    const rest = line.slice(index + 1);

    if (
      rest.startsWith('--hash') ||
      rest.startsWith('--config-settings') ||
      rest.startsWith('--global-option')
    ) {
      return { hashed: rest.includes('--hash'), text: line.slice(0, index).trim() };
    }
  }

  return { hashed: false, text: line };
}
