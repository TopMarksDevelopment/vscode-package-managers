import type { Clause, SpecifierSet } from './specifiers';
import { parseSpecifierSet, satisfies } from './specifiers';
import type { Version } from './versions';
import { compareParsed, formatVersion, parseVersion } from './versions';

/**
 * Poetry's own constraint syntax, as `[tool.poetry.dependencies]` writes it: `^1.2`, `~1.2`,
 * `1.2.*`, `*`, a bare version, the PEP 440 operators, a comma or a space for "and" and `||` or `|`
 * for "or". Read into alternatives, each a PEP 440 specifier set, so one matcher serves both
 * syntaxes; tested against `poetry-core`'s own answers.
 */
export type PoetryConstraint = readonly SpecifierSet[];

const MAX_CONSTRAINT = 1024;
const MAX_ALTERNATIVES = 16;
const MAX_CLAUSES = 32;
const OPERATOR_ONLY = /^(?:===|==|!=|<=|>=|~=|<|>|\^|~)$/u;

export function parsePoetryConstraint(text: string): PoetryConstraint | undefined {
  if (text.length > MAX_CONSTRAINT) {
    return undefined;
  }

  // `||` and `|` both mean "or".
  const alternatives = text.replaceAll('||', '|').split('|');

  if (alternatives.length === 0 || alternatives.length > MAX_ALTERNATIVES) {
    return undefined;
  }

  const result: SpecifierSet[] = [];

  for (const alternative of alternatives) {
    const set = parseAlternative(alternative);

    if (!set) {
      return undefined;
    }

    result.push(set);
  }

  return result;
}

function parseAlternative(text: string): SpecifierSet | undefined {
  const clauses: Clause[] = [];

  for (const piece of text.split(',')) {
    const words = piece.split(/\s+/u).filter((word) => word.length > 0);

    // Nothing between two commas, or between two bars, is not a constraint.
    if (words.length === 0) {
      return undefined;
    }

    for (let index = 0; index < words.length; index += 1) {
      let word = words[index] as string;

      // `>= 1.2` writes the operator and the version apart.
      if (OPERATOR_ONLY.test(word)) {
        const next = words[index + 1];

        if (next === undefined) {
          return undefined;
        }

        word += next;
        index += 1;
      }

      const part = parsePart(word);

      if (!part) {
        return undefined;
      }

      clauses.push(...part);

      if (clauses.length > MAX_CLAUSES) {
        return undefined;
      }
    }
  }

  return clauses;
}

function parsePart(word: string): SpecifierSet | undefined {
  if (word === '*') {
    return [];
  }

  if (word.startsWith('^')) {
    return bounded(word.slice(1), caretCeiling);
  }

  if (word.startsWith('~') && !word.startsWith('~=')) {
    return bounded(word.slice(1), tildeCeiling);
  }

  // A bare version is exactly that version, and `1.2.*` is PEP 440's prefix.
  return parseSpecifierSet(/^[<>=!~]/u.test(word) ? word : `==${word}`);
}

/** `>=version,<ceiling`, written as specifier text so the one reader checks it. */
function bounded(
  text: string,
  ceiling: (release: readonly number[]) => readonly number[],
): SpecifierSet | undefined {
  const version = parseVersion(text);

  if (!version || version.local !== undefined) {
    return undefined;
  }

  const upper: Version = { epoch: version.epoch, release: ceiling(version.release) };

  return parseSpecifierSet(`>=${formatVersion(version)},<${formatVersion(upper)}`);
}

/** Up to the next leftmost non-zero part: `^1.2.3` below 2, `^0.2.3` below 0.3, `^0.0.3` below 0.0.4. */
function caretCeiling(release: readonly number[]): readonly number[] {
  const index = release.findIndex((part) => part !== 0);
  const at = index === -1 ? release.length - 1 : index;

  return release.map((part, position) => (position < at ? part : position === at ? part + 1 : 0));
}

/** Up to the next minor: `~1.2.3` and `~1.2` below 1.3, `~1` below 2. */
function tildeCeiling(release: readonly number[]): readonly number[] {
  const at = release.length === 1 ? 0 : 1;

  return release.map((part, position) => (position < at ? part : position === at ? part + 1 : 0));
}

export function satisfiesPoetry(version: Version, constraint: PoetryConstraint): boolean {
  return (
    constraint.some((set) => satisfies(version, set)) || betweenTouchingRanges(version, constraint)
  );
}

/**
 * Poetry joins ranges that touch: `^1.0 || ^2.0` is to it `>=1.0,<3.0`, which admits `2.0rc1`
 * although neither half does (seen with poetry-core). So a pre-release that one alternative leaves
 * out only because it is a pre-release of its ceiling is admitted when another begins at that ceiling.
 */
function betweenTouchingRanges(version: Version, constraint: PoetryConstraint): boolean {
  if (version.pre === undefined && version.dev === undefined) {
    return false;
  }

  return constraint.some((set) =>
    set.some(
      (ceiling, index) =>
        ceiling.operator === '<' &&
        ceiling.version !== undefined &&
        compareParsed(version, ceiling.version) < 0 &&
        satisfies(
          version,
          set.filter((_clause, other) => other !== index),
        ) &&
        constraint.some((other) =>
          other.some(
            (floor) =>
              floor.operator === '>=' &&
              floor.version !== undefined &&
              compareParsed(floor.version, ceiling.version as Version) === 0,
          ),
        ),
    ),
  );
}

/** Undefined when either cannot be read, which is never "no". */
export function satisfiesPoetryText(constraint: string, version: string): boolean | undefined {
  const parsed = parsePoetryConstraint(constraint);
  const candidate = parseVersion(version);

  return parsed && candidate ? satisfiesPoetry(candidate, parsed) : undefined;
}
