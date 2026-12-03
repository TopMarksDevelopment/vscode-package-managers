import { isValidPackageName, isValidSectionName } from '../shared/names';
import { parseSpecifierSet } from './specifiers';

/**
 * One PEP 508 requirement: a name, optional extras, then a specifier set or `@` and an address, then
 * an optional marker. The address of a direct reference is not kept: it is the repository's text,
 * can hold a user name and password, and is never asked.
 */
export interface Requirement {
  /** `name @ address`: not from an index, so never looked up. */
  readonly direct: boolean;
  readonly extras: readonly string[];
  /** The environment marker, as written and cut to a length: shown, never evaluated. */
  readonly marker?: string;
  /** The name as the file spells it. */
  readonly name: string;
  /** The specifier set as written, without parentheses; absent when there is none. */
  readonly specifier?: string;
}

/** Longer than any real requirement; a file chooses its lines. */
export const MAX_REQUIREMENT = 4096;
const MAX_MARKER = 256;
const MAX_EXTRAS = 32;

/**
 * Reads a requirement, looking at each character once. Undefined for text that is not one: the
 * caller says the line could not be read, and nothing is guessed from part of it.
 */
export function parseRequirement(text: string): Requirement | undefined {
  if (text.length > MAX_REQUIREMENT) {
    return undefined;
  }

  const line = text.trim();
  let position = 0;

  while (position < line.length && isNameCharacter(line.charCodeAt(position))) {
    position += 1;
  }

  const name = line.slice(0, position);

  if (!isValidPackageName(name)) {
    return undefined;
  }

  position = skipSpaces(line, position);

  let extras: string[] = [];

  if (line.charAt(position) === '[') {
    const close = line.indexOf(']', position);

    if (close === -1) {
      return undefined;
    }

    const inside = line.slice(position + 1, close).trim();

    extras = inside.length === 0 ? [] : inside.split(',').map((extra) => extra.trim());

    if (extras.length > MAX_EXTRAS || !extras.every(isValidSectionName)) {
      return undefined;
    }

    position = skipSpaces(line, close + 1);
  }

  if (line.charAt(position) === '@') {
    // After an address a marker needs a space before its `;`, since an address may hold one.
    const markerAt = line.indexOf(' ;', position);

    return {
      direct: true,
      extras,
      name,
      ...markerOf(markerAt === -1 ? undefined : line.slice(markerAt + 2)),
    };
  }

  const markerAt = line.indexOf(';', position);
  let specifier = (markerAt === -1 ? line.slice(position) : line.slice(position, markerAt)).trim();

  if (specifier.startsWith('(')) {
    if (!specifier.endsWith(')')) {
      return undefined;
    }

    specifier = specifier.slice(1, -1).trim();
  }

  if (parseSpecifierSet(specifier) === undefined) {
    return undefined;
  }

  return {
    direct: false,
    extras,
    name,
    ...(specifier.length === 0 ? {} : { specifier }),
    ...markerOf(markerAt === -1 ? undefined : line.slice(markerAt + 1)),
  };
}

function markerOf(text: string | undefined): { readonly marker?: string } {
  const marker = text?.trim();

  return marker ? { marker: marker.slice(0, MAX_MARKER) } : {};
}

function isNameCharacter(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 45 ||
    code === 46 ||
    code === 95
  );
}

function skipSpaces(line: string, from: number): number {
  let position = from;

  while (line.charCodeAt(position) === 32 || line.charCodeAt(position) === 9) {
    position += 1;
  }

  return position;
}
