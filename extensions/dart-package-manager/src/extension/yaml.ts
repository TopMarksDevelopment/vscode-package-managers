import { isAlias, isMap, isScalar, isSeq, LineCounter, parseDocument } from 'yaml';
import type { Document, YAMLError } from 'yaml';

/**
 * A mapping as the reader returns it: a null-prototype object whose keys are any text the file
 * wrote, `__proto__` included, so it is read only through `own` and `entriesOf`, never by plain
 * property access or a spread.
 */
export interface YamlMap {
  readonly [key: string]: YamlValue;
}

export type YamlValue = boolean | number | readonly YamlValue[] | string | YamlMap | null;

/** Text that is not YAML this reader accepts, or is too long, with a message safe to show. */
export class YamlReadError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'YamlReadError';
  }
}

/** The aliases one file may use. A pubspec has no need of any; a few are allowed, not a bomb. */
export const MAX_ALIASES = 50;

/** Deeper than any pubspec or lock nests (a lock entry is four levels). */
const MAX_DEPTH = 100;

/**
 * What YAML forbids in a file: the C0 controls but tab, line feed and carriage return, and DEL.
 * Refused before parsing, so a NUL or a terminal escape never reaches a value, a log or the view.
 */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u;

/**
 * Reads one YAML 1.2 document with eemeli/yaml (decision D1 of the Dart design), bounded the way
 * the Cargo manager bounds `smol-toml`: the text is refused over `maxCharacters` before it is
 * parsed; at most 50 aliases are resolved, so an alias bomb fails rather than expands; keys must be
 * unique, as pub requires; only the core schema's types are read (no merge keys, no YAML 1.1
 * timestamps or binaries, and a tag the schema does not know is refused); and nesting deeper than
 * 100 levels is refused, before the library's own recursion could run out of stack.
 *
 * The library's messages quote the source around an error, and a pubspec can hold an address with a
 * password in it, so an error keeps only the place and the library's fixed error code.
 */
export function parseYaml(text: string, maxCharacters: number): YamlValue {
  if (text.length > maxCharacters) {
    throw new YamlReadError(`it is longer than ${String(maxCharacters)} characters`);
  }

  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const control = CONTROL.exec(source);

  if (control) {
    throw new YamlReadError(`${placeOf(source, control.index)}: it holds a control character`);
  }

  let document: Document.Parsed;
  const lines = new LineCounter();

  try {
    document = parseDocument(source, {
      customTags: [],
      lineCounter: lines,
      merge: false,
      prettyErrors: true,
      resolveKnownTags: false,
      schema: 'core',
      strict: true,
      // The library's own check compares each key with every key before it: 50,000 keys took 32
      // seconds. `convert` checks with a set instead.
      uniqueKeys: false,
      version: '1.2',
    });
  } catch {
    throw new YamlReadError('it could not be read as YAML');
  }

  const [problem] = [...document.errors, ...document.warnings];

  if (problem) {
    throw readErrorOf(problem);
  }

  return convert(document.contents, { aliases: 0, document, lines }, 1);
}

function readErrorOf(problem: YAMLError): YamlReadError {
  const place = problem.linePos?.[0];
  const code = problem.code.toLowerCase().replaceAll('_', ' ');

  return new YamlReadError(
    place ? `line ${String(place.line)}, column ${String(place.col)}: ${code}` : code,
  );
}

function placeOf(text: string, index: number): string {
  const before = text.slice(0, index);
  const line = before.split('\n').length;
  const column = index - before.lastIndexOf('\n');

  return `line ${String(line)}, column ${String(column)}`;
}

/**
 * The value of one node, walked by hand rather than through the library's `toJS`, so that every
 * mapping has a null prototype, a key that is not a string is dropped, depth is bounded, and every
 * alias counts towards the cap however often its anchor is used.
 */
interface Walk {
  aliases: number;
  readonly document: Document.Parsed;
  readonly lines: LineCounter;
}

function convert(node: unknown, walk: Walk, depth: number): YamlValue {
  if (depth > MAX_DEPTH) {
    throw new YamlReadError(`it nests more than ${String(MAX_DEPTH)} levels deep`);
  }

  if (node === null || node === undefined) {
    return null;
  }

  if (isAlias(node)) {
    walk.aliases += 1;

    if (walk.aliases > MAX_ALIASES) {
      throw new YamlReadError(`it uses more than ${String(MAX_ALIASES)} aliases`);
    }

    const target = node.resolve(walk.document);

    if (target === undefined) {
      throw new YamlReadError('an alias names no anchor before it');
    }

    return convert(target, walk, depth + 1);
  }

  if (isMap(node)) {
    const map = Object.create(null) as Record<string, YamlValue>;

    for (const pair of node.items) {
      const key = isScalar(pair.key) ? pair.key.value : pair.key;

      if (typeof key !== 'string') {
        continue;
      }

      if (Object.hasOwn(map, key)) {
        const offset = isScalar(pair.key) ? pair.key.range?.[0] : undefined;
        const place = offset === undefined ? undefined : walk.lines.linePos(offset);

        throw new YamlReadError(
          `${place ? `line ${String(place.line)}, column ${String(place.col)}: ` : ''}duplicate key`,
        );
      }

      map[key] = convert(pair.value, walk, depth + 1);
    }

    return map;
  }

  if (isSeq(node)) {
    return node.items.map((item) => convert(item, walk, depth + 1));
  }

  if (isScalar(node)) {
    const { value } = node;

    return typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value === null
      ? value
      : null;
  }

  throw new YamlReadError('it holds a value of a kind this reader does not read');
}

export function isYamlMap(value: unknown): value is YamlMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A key's value, only when the value is a mapping that itself has the key. */
export function own(map: unknown, key: string): YamlValue | undefined {
  return isYamlMap(map) && Object.hasOwn(map, key) ? map[key] : undefined;
}

export function mapOf(map: unknown, key: string): YamlMap | undefined {
  const value = own(map, key);
  return isYamlMap(value) ? value : undefined;
}

export function stringOf(map: unknown, key: string): string | undefined {
  const value = own(map, key);
  return typeof value === 'string' ? value : undefined;
}

/** A mapping's own keys and values, in the order the file wrote them. */
export function entriesOf(map: unknown): (readonly [string, YamlValue])[] {
  return isYamlMap(map) ? Object.keys(map).map((key) => [key, map[key] as YamlValue] as const) : [];
}
