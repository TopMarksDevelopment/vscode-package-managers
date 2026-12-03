import { isTable, parseToml, TomlReadError } from './toml';
import type { TomlTable } from './toml';

/**
 * Edits to a TOML file that no Cargo command makes: one string replaced, one table appended, or
 * one table removed. Nothing else in the file is touched, so comments, order, spacing and line
 * endings stay as they were written. The safety does not rest on this scanner reading TOML
 * correctly: every result is read again by `smol-toml`, the reader the manager trusts for every
 * other decision, and compared as a whole with the document the edit means. Anything else, a
 * second place the edit could go, or a place the scanner cannot see, and the edit is refused.
 * See the design's "Editing what Cargo has no command for".
 */
export type TomlEdit =
  { readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: string };

const BARE_KEY = /^[A-Za-z0-9_-]+$/u;
/** Printable ASCII with no quote or backslash: the only values written, so none needs escaping. */
const PLAIN_VALUE = {
  test: (value: string): boolean => /^[ -~]+$/u.test(value) && !/["\\]/u.test(value),
};

const UNSEEN = 'it is written in a form this view does not edit; change it in the file';

/** One key and value, or one table header, as the scanner found it, with where it is. */
interface Statement {
  readonly kind: 'arrayHeader' | 'header' | 'pair';
  /** The full path a pair sets or a header opens; undefined when a key could not be read. */
  readonly path: readonly string[] | undefined;
  /** Where its line starts, and where the line after it starts. */
  readonly start: number;
  readonly next: number;
  /** A pair's value. */
  readonly value?: Span;
}

interface Span {
  readonly end: number;
  readonly start: number;
}

class Unreadable extends Error {}

/** Sets the string at `path`, where the file already has one, to `value`. */
export function setString(
  text: string,
  path: readonly string[],
  value: string,
  maxCharacters: number,
): TomlEdit {
  const before = read(text, maxCharacters);

  if (!before.ok) {
    return before;
  }

  if (!PLAIN_VALUE.test(value)) {
    return refuse('the new value would need escaping');
  }

  if (typeof valueAt(before.table, path) !== 'string') {
    return refuse(UNSEEN);
  }

  const statements = scan(text);

  if (!statements) {
    return refuse(UNSEEN);
  }

  const spans = statements.flatMap((statement) => stringSpans(text, statement, path));

  if (spans.length !== 1) {
    return refuse(UNSEEN);
  }

  const span = spans[0] as Span;
  const after = `${text.slice(0, span.start)}"${value}"${text.slice(span.end)}`;

  return verify(after, maxCharacters, withValue(before.table, path, value));
}

/** Appends `[path]` with string keys at the end of the file, where the file has no such table. */
export function addTable(
  text: string,
  path: readonly string[],
  entries: readonly (readonly [string, string])[],
  maxCharacters: number,
): TomlEdit {
  const before = read(text, maxCharacters);

  if (!before.ok) {
    return before;
  }

  if (
    path.length === 0 ||
    ![...path, ...entries.map(([key]) => key)].every((key) => BARE_KEY.test(key)) ||
    !entries.every(([, value]) => PLAIN_VALUE.test(value))
  ) {
    return refuse('a name or a value would need quoting or escaping');
  }

  if (valueAt(before.table, path) !== undefined) {
    return refuse('it is already declared in this file');
  }

  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const body = text.length === 0 || text.endsWith('\n') ? text : `${text}${eol}`;
  const gap = body.trim() === '' ? '' : eol;
  const table = [`[${path.join('.')}]`, ...entries.map(([key, value]) => `${key} = "${value}"`)];
  const after = `${body}${gap}${table.join(eol)}${eol}`;
  const added: Record<string, unknown> = Object.create(null) as Record<string, unknown>;

  for (const [key, value] of entries) {
    added[key] = value;
  }

  return verify(after, maxCharacters, withValue(before.table, path, added));
}

/**
 * Removes the table at `path`: its header and keys, an inline entry on one line, or dotted keys
 * that set it, each as whole lines. A subtable or an array of tables under it is refused, since
 * removing it would be more than one table's lines.
 */
export function removeTable(
  text: string,
  path: readonly string[],
  maxCharacters: number,
): TomlEdit {
  const before = read(text, maxCharacters);

  if (!before.ok) {
    return before;
  }

  if (!isTable(valueAt(before.table, path))) {
    return refuse('it is not declared in this file');
  }

  const statements = scan(text);

  if (!statements) {
    return refuse(UNSEEN);
  }

  const ranges: Span[] = [];
  let open: { start: number; end: number } | undefined;

  for (const statement of statements) {
    const within = statement.path !== undefined && startsWith(statement.path, path);

    if (statement.kind !== 'pair') {
      if (open) {
        ranges.push(open);
        open = undefined;
      }

      if (within && (statement.kind === 'arrayHeader' || statement.path?.length !== path.length)) {
        return refuse(UNSEEN);
      }

      if (within) {
        open = { end: statement.next, start: statement.start };
      }

      continue;
    }

    if (open) {
      open.end = statement.next;
    } else if (within) {
      ranges.push({ end: statement.next, start: statement.start });
    }
  }

  if (open) {
    ranges.push(open);
  }

  if (ranges.length === 0) {
    return refuse(UNSEEN);
  }

  let after = text;

  for (const range of [...ranges].reverse()) {
    after = cut(after, range);
  }

  return verify(after, maxCharacters, withoutValue(before.table, path));
}

/**
 * Removes a range of whole lines, and one blank line beside it that would otherwise be left doubled,
 * at the end, or at the top of what followed.
 */
function cut(text: string, range: Span): string {
  const previous = previousLine(text, range.start);
  const followingEnd = lineEnd(text, range.end);
  const following = text.slice(range.end, followingEnd);
  const blankBefore = previous !== undefined && text.slice(previous, range.start).trim() === '';
  const blankAfter = range.end < text.length && following.trim() === '';

  if (blankBefore && (blankAfter || range.end >= text.length)) {
    return text.slice(0, previous) + text.slice(range.end);
  }

  if (!blankBefore && blankAfter) {
    return text.slice(0, range.start) + text.slice(Math.min(text.length, followingEnd + 1));
  }

  return text.slice(0, range.start) + text.slice(range.end);
}

function previousLine(text: string, start: number): number | undefined {
  if (start === 0) {
    return undefined;
  }

  const before = text.lastIndexOf('\n', start - 2);
  return before + 1;
}

function lineEnd(text: string, from: number): number {
  const end = text.indexOf('\n', from);
  return end < 0 ? text.length : end;
}

function refuse(reason: string): TomlEdit {
  return { ok: false, reason };
}

function read(
  text: string,
  maxCharacters: number,
):
  | { readonly ok: true; readonly table: TomlTable }
  | { readonly ok: false; readonly reason: string } {
  try {
    return { ok: true, table: parseToml(text, maxCharacters) };
  } catch (error) {
    return refuse(
      error instanceof TomlReadError ? `the file is not valid TOML (${error.message})` : UNSEEN,
    ) as { readonly ok: false; readonly reason: string };
  }
}

/** The edit stands only if the new text reads as exactly the document it was meant to be. */
function verify(after: string, maxCharacters: number, expected: TomlTable): TomlEdit {
  const result = read(after, maxCharacters);

  return result.ok && sameValue(result.table, expected)
    ? { ok: true, text: after }
    : refuse('the edit did not read back as the change asked for, so nothing was written');
}

function startsWith(path: readonly string[], prefix: readonly string[]): boolean {
  return prefix.length <= path.length && prefix.every((key, index) => path[index] === key);
}

function valueAt(table: TomlTable, path: readonly string[]): unknown {
  let current: unknown = table;

  for (const key of path) {
    if (!isTable(current) || !Object.hasOwn(current, key)) {
      return undefined;
    }

    current = current[key];
  }

  return current;
}

/** A copy of the document with one value set, its tables made as needed, all null-prototype. */
function withValue(table: TomlTable, path: readonly string[], value: unknown): TomlTable {
  const [key, ...rest] = path;
  const copy = Object.assign(Object.create(null) as Record<string, unknown>, table);

  if (key === undefined) {
    return copy;
  }

  const child = Object.hasOwn(table, key) ? table[key] : undefined;
  copy[key] =
    rest.length === 0
      ? value
      : withValue(isTable(child) ? child : (Object.create(null) as TomlTable), rest, value);
  return copy;
}

/** A copy without the value at `path`; a table left empty by it is dropped, as the lines are. */
function withoutValue(table: TomlTable, path: readonly string[]): TomlTable {
  const [key, ...rest] = path;
  const copy = Object.assign(Object.create(null) as Record<string, unknown>, table);

  if (key === undefined || !Object.hasOwn(table, key)) {
    return copy;
  }

  if (rest.length === 0) {
    return Object.assign(
      Object.create(null) as Record<string, unknown>,
      Object.fromEntries(Object.entries(table).filter(([name]) => name !== key)),
    );
  }

  const child = table[key];

  if (isTable(child)) {
    const inner = withoutValue(child, rest);
    copy[key] = inner;

    if (Object.keys(inner).length === 0 && Object.keys(child).length === 1) {
      // `[registries.corp]` alone makes `registries`; the explicit `[registries]` header would
      // keep it. Either is the same document to Cargo, so both are accepted below.
      copy[key] = EMPTY_OR_ABSENT;
    }
  }

  return copy;
}

const EMPTY_OR_ABSENT = Symbol('empty or absent');

function sameValue(actual: unknown, expected: unknown): boolean {
  if (expected === EMPTY_OR_ABSENT) {
    return actual === undefined || (isTable(actual) && Object.keys(actual).length === 0);
  }

  if (actual instanceof Date || expected instanceof Date) {
    return (
      actual instanceof Date &&
      expected instanceof Date &&
      actual.constructor === expected.constructor &&
      actual.toISOString() === expected.toISOString()
    );
  }

  if (Array.isArray(actual) || Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      Array.isArray(expected) &&
      actual.length === expected.length &&
      actual.every((item, index) => sameValue(item, expected[index]))
    );
  }

  if (isTable(actual) || isTable(expected)) {
    if (!isTable(actual) || !isTable(expected)) {
      return false;
    }

    const keys = new Set([...Object.keys(actual), ...Object.keys(expected)]);

    return [...keys].every((key) =>
      sameValue(
        Object.hasOwn(actual, key) ? actual[key] : undefined,
        Object.hasOwn(expected, key) ? expected[key] : undefined,
      ),
    );
  }

  return Object.is(actual, expected);
}

/** The single-line string a statement holds at `path`, directly or inside its inline tables. */
function stringSpans(text: string, statement: Statement, path: readonly string[]): Span[] {
  if (statement.kind !== 'pair' || !statement.path || !statement.value) {
    return [];
  }

  return spansIn(text, statement.path, statement.value, path);
}

function spansIn(
  text: string,
  at: readonly string[],
  value: Span,
  path: readonly string[],
): Span[] {
  if (!startsWith(path, at)) {
    return [];
  }

  if (at.length === path.length) {
    const quote = text[value.start];
    const single =
      (quote === '"' || quote === "'") &&
      !text.startsWith(quote.repeat(3), value.start) &&
      !text.slice(value.start, value.end).includes('\n');

    return single ? [value] : [];
  }

  if (text[value.start] !== '{') {
    return [];
  }

  const lexer = new Lexer(text);
  lexer.at = value.start;

  try {
    return lexer
      .inlineTable()
      .flatMap((entry) =>
        entry.path ? spansIn(text, [...at, ...entry.path], entry.value, path) : [],
      );
  } catch {
    return [];
  }
}

/** Every statement in the file, in order, or undefined when the scanner cannot read it. */
function scan(text: string): Statement[] | undefined {
  const lexer = new Lexer(text);
  const statements: Statement[] = [];
  let table: readonly string[] | undefined = [];

  try {
    while (lexer.at < text.length) {
      const start = lexer.at;
      lexer.spaces();

      if (lexer.lineEnds()) {
        lexer.newline();
        continue;
      }

      if (lexer.peek() === '[') {
        const array = text.startsWith('[[', lexer.at);
        lexer.at += array ? 2 : 1;
        lexer.spaces();
        const path = lexer.key();
        lexer.spaces();
        lexer.expect(array ? ']]' : ']');
        lexer.endOfLine();
        // A key inside an array of tables is never one this editor looks for.
        table = array ? undefined : path;
        statements.push({
          kind: array ? 'arrayHeader' : 'header',
          next: lexer.at,
          path,
          start,
        });
        continue;
      }

      const key = lexer.key();
      lexer.spaces();
      lexer.expect('=');
      lexer.spaces();
      const value = lexer.value();
      lexer.endOfLine();
      statements.push({
        kind: 'pair',
        next: lexer.at,
        path: table && key ? [...table, ...key] : undefined,
        start,
        value,
      });
    }
  } catch (error) {
    if (error instanceof Unreadable) {
      return undefined;
    }

    throw error;
  }

  return statements;
}

/**
 * Just enough of TOML to find where each statement and value starts and ends. It reads a key's
 * text only when it is bare or a quoted key with no escape; another key is `undefined`, which never
 * matches a path, so the edit is refused rather than guessed.
 */
class Lexer {
  public at = 0;

  public constructor(private readonly text: string) {}

  public peek(): string | undefined {
    return this.text[this.at];
  }

  public spaces(): void {
    while (this.peek() === ' ' || this.peek() === '\t') {
      this.at++;
    }
  }

  /** At a comment, a line break or the end, with only spaces before. */
  public lineEnds(): boolean {
    const next = this.peek();
    return next === undefined || next === '#' || next === '\n' || next === '\r';
  }

  /** Past a comment and the line break after it. */
  public newline(): void {
    const end = this.text.indexOf('\n', this.at);
    this.at = end < 0 ? this.text.length : end + 1;
  }

  public endOfLine(): void {
    this.spaces();

    if (!this.lineEnds()) {
      throw new Unreadable();
    }

    this.newline();
  }

  public expect(token: string): void {
    if (!this.text.startsWith(token, this.at)) {
      throw new Unreadable();
    }

    this.at += token.length;
  }

  /** A dotted key; undefined (but skipped) when a part of it is written with an escape. */
  public key(): string[] | undefined {
    const parts: (string | undefined)[] = [this.keyPart()];

    for (;;) {
      const mark = this.at;
      this.spaces();

      if (this.peek() !== '.') {
        this.at = mark;
        break;
      }

      this.at++;
      this.spaces();
      parts.push(this.keyPart());
    }

    return parts.every((part) => part !== undefined) ? (parts as string[]) : undefined;
  }

  private keyPart(): string | undefined {
    const next = this.peek();

    if (next === '"' || next === "'") {
      const span = this.singleLineString(next);
      const inner = this.text.slice(span.start + 1, span.end - 1);

      return next === '"' && inner.includes('\\') ? undefined : inner;
    }

    const start = this.at;

    while (this.at < this.text.length && /[A-Za-z0-9_-]/u.test(this.text[this.at] as string)) {
      this.at++;
    }

    if (this.at === start) {
      throw new Unreadable();
    }

    return this.text.slice(start, this.at);
  }

  public value(): Span {
    const start = this.at;
    const next = this.peek();

    if (next === '"' || next === "'") {
      if (this.text.startsWith(next.repeat(3), this.at)) {
        this.multiLineString(next);
      } else {
        this.singleLineString(next);
      }
    } else if (next === '[') {
      this.array();
    } else if (next === '{') {
      this.inlineTable();
    } else {
      while (this.at < this.text.length && !/[\s,\]}#]/u.test(this.text[this.at] as string)) {
        this.at++;
      }

      if (this.at === start) {
        throw new Unreadable();
      }
    }

    return { end: this.at, start };
  }

  private singleLineString(quote: string): Span {
    const start = this.at;
    this.at++;

    while (this.at < this.text.length) {
      const character = this.text[this.at];

      if (character === '\n') {
        break;
      }

      if (quote === '"' && character === '\\') {
        this.at += 2;
        continue;
      }

      this.at++;

      if (character === quote) {
        return { end: this.at, start };
      }
    }

    throw new Unreadable();
  }

  private multiLineString(quote: string): void {
    const fence = quote.repeat(3);
    this.at += 3;

    while (this.at < this.text.length) {
      if (quote === '"' && this.text[this.at] === '\\') {
        this.at += 2;
        continue;
      }

      if (this.text.startsWith(fence, this.at)) {
        this.at += 3;

        // Up to two more quotes belong to the string's text.
        for (let extra = 0; extra < 2 && this.peek() === quote; extra++) {
          this.at++;
        }

        return;
      }

      this.at++;
    }

    throw new Unreadable();
  }

  /** Spaces, line breaks and comments, which an array allows between its values. */
  private gaps(): void {
    for (;;) {
      this.spaces();
      const next = this.peek();

      if (next === '\n' || next === '\r' || next === '#') {
        this.newline();
      } else {
        return;
      }
    }
  }

  private array(): void {
    this.at++;
    this.gaps();

    while (this.peek() !== ']') {
      this.value();
      this.gaps();

      if (this.peek() === ',') {
        this.at++;
        this.gaps();
      } else if (this.peek() !== ']') {
        throw new Unreadable();
      }
    }

    this.at++;
  }

  public inlineTable(): { readonly path: string[] | undefined; readonly value: Span }[] {
    const entries: { path: string[] | undefined; value: Span }[] = [];
    this.at++;
    this.spaces();

    while (this.peek() !== '}') {
      const path = this.key();
      this.spaces();
      this.expect('=');
      this.spaces();
      entries.push({ path, value: this.value() });
      this.spaces();

      if (this.peek() === ',') {
        this.at++;
        this.spaces();
      } else if (this.peek() !== '}') {
        throw new Unreadable();
      }
    }

    this.at++;
    return entries;
  }
}
