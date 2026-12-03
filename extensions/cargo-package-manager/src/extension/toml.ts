import { parse, TomlError } from 'smol-toml';

import { maskAddresses } from '../../../../src/family/extension/sourcePlace';

/**
 * A table as the reader returns it: a key is any text the file wrote, `__proto__` included, so a
 * table is read only through `own` and `entriesOf`, never by plain property access or a spread.
 */
export type TomlTable = Readonly<Record<string, unknown>>;

/** Text that is not TOML, or is longer than the caller allows, with a message safe to show. */
export class TomlReadError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'TomlReadError';
  }
}

/**
 * Reads TOML 1.0 with `smol-toml`, which reads in time that grows with the text (it is tested so in
 * `toml.unit.test.ts`), gives every table a null prototype, and refuses deep nesting. The library's
 * message quotes the lines around the error, and a manifest can hold an address with a password in
 * it, so only the reason and the place are kept.
 */
export function parseToml(text: string, maxCharacters: number): TomlTable {
  if (text.length > maxCharacters) {
    throw new TomlReadError(`it is longer than ${String(maxCharacters)} characters`);
  }

  try {
    return parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as TomlTable;
  } catch (error) {
    if (error instanceof TomlError) {
      const reason = (error.message.split('\n', 1)[0] ?? '').replace(
        /^Invalid TOML document:\s*/u,
        '',
      );

      throw new TomlReadError(
        `line ${String(error.line)}, column ${String(error.column)}: ${maskAddresses(reason)}`,
      );
    }

    throw new TomlReadError('it could not be read as TOML');
  }
}

export function isTable(value: unknown): value is TomlTable {
  return (
    typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)
  );
}

/** A key's value, only when the table itself has the key: nothing is read from a prototype. */
export function own(table: TomlTable | undefined, key: string): unknown {
  return table !== undefined && Object.hasOwn(table, key) ? table[key] : undefined;
}

export function tableOf(table: TomlTable | undefined, key: string): TomlTable | undefined {
  const value = own(table, key);
  return isTable(value) ? value : undefined;
}

export function stringOf(table: TomlTable | undefined, key: string): string | undefined {
  const value = own(table, key);
  return typeof value === 'string' ? value : undefined;
}

/** A table's own keys and values, in the order the file wrote them. */
export function entriesOf(table: TomlTable | undefined): (readonly [string, unknown])[] {
  return table === undefined ? [] : Object.keys(table).map((key) => [key, table[key]] as const);
}
