/**
 * PEP 440 versions: `[N!]N(.N)*[{a|b|rc}N][.postN][.devN][+local]`, with the spellings the
 * specification says normalise to it. Read by a scanner that looks at each character once, since a
 * manifest, a lock and an index all write versions and none of them is trusted.
 */
export interface Version {
  readonly dev?: number;
  readonly epoch: number;
  readonly local?: readonly (number | string)[];
  readonly post?: number;
  readonly pre?: { readonly letter: 'a' | 'b' | 'rc'; readonly number: number };
  readonly release: readonly number[];
}

const MAX_VERSION = 128;
/** A number of more digits than this is not a safe integer, so it could not be compared. */
const MAX_DIGITS = 15;
const MAX_RELEASE_PARTS = 16;
const MAX_LOCAL_PARTS = 8;

const PRE_LETTERS: readonly (readonly [string, 'a' | 'b' | 'rc'])[] = [
  ['alpha', 'a'],
  ['beta', 'b'],
  ['preview', 'rc'],
  ['pre', 'rc'],
  ['rc', 'rc'],
  ['a', 'a'],
  ['b', 'b'],
  ['c', 'rc'],
];
const POST_WORDS = ['post', 'rev', 'r'];

class Scanner {
  public position = 0;

  public constructor(public readonly text: string) {}

  public get done(): boolean {
    return this.position >= this.text.length;
  }

  public peek(): string {
    return this.text.charAt(this.position);
  }

  public take(literal: string): boolean {
    if (this.text.startsWith(literal, this.position)) {
      this.position += literal.length;
      return true;
    }

    return false;
  }

  public separator(): boolean {
    const character = this.peek();

    if (character === '.' || character === '-' || character === '_') {
      this.position += 1;
      return true;
    }

    return false;
  }

  public digits(): number | undefined {
    const start = this.position;

    while (isDigit(this.text.charCodeAt(this.position))) {
      this.position += 1;
    }

    const length = this.position - start;

    if (length === 0 || length > MAX_DIGITS) {
      this.position = start;
      return undefined;
    }

    return Number(this.text.slice(start, this.position));
  }
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isAlphanumeric(code: number): boolean {
  return isDigit(code) || (code >= 97 && code <= 122);
}

/** The version text names, or undefined when it is not a PEP 440 version. */
export function parseVersion(text: string): Version | undefined {
  const trimmed = text.trim().toLowerCase();

  if (trimmed.length === 0 || trimmed.length > MAX_VERSION) {
    return undefined;
  }

  const scanner = new Scanner(trimmed);

  scanner.take('v');

  let first = scanner.digits();

  if (first === undefined) {
    return undefined;
  }

  let epoch = 0;

  if (scanner.take('!')) {
    epoch = first;
    first = scanner.digits();

    if (first === undefined) {
      return undefined;
    }
  }

  const release = [first];

  // A dot is part of the release only when a number follows it: `1.0.dev1` and `1.0.post1` do not.
  while (scanner.peek() === '.' && isDigit(trimmed.charCodeAt(scanner.position + 1))) {
    scanner.position += 1;

    const part = scanner.digits();

    if (part === undefined || release.length >= MAX_RELEASE_PARTS) {
      return undefined;
    }

    release.push(part);
  }

  const pre = readPre(scanner);
  const post = readPost(scanner);
  const dev = readDev(scanner);
  const local = scanner.take('+') ? readLocal(scanner) : undefined;

  if (!scanner.done || local === null) {
    return undefined;
  }

  return {
    epoch,
    release,
    ...(dev === undefined ? {} : { dev }),
    ...(local === undefined ? {} : { local }),
    ...(post === undefined ? {} : { post }),
    ...(pre === undefined ? {} : { pre }),
  };
}

function readPre(scanner: Scanner): Version['pre'] {
  const start = scanner.position;

  scanner.separator();

  for (const [word, letter] of PRE_LETTERS) {
    if (scanner.take(word)) {
      const afterWord = scanner.position;

      scanner.separator();

      const number = scanner.digits();

      if (number === undefined) {
        scanner.position = afterWord;
      }

      return { letter, number: number ?? 0 };
    }
  }

  scanner.position = start;
  return undefined;
}

function readPost(scanner: Scanner): number | undefined {
  const start = scanner.position;

  // `1.0-1` is the one spelling of a post-release with no word.
  if (scanner.take('-')) {
    const number = scanner.digits();

    if (number !== undefined) {
      return number;
    }

    scanner.position = start;
  }

  scanner.separator();

  for (const word of POST_WORDS) {
    if (scanner.take(word)) {
      const afterWord = scanner.position;

      scanner.separator();

      const number = scanner.digits();

      if (number === undefined) {
        scanner.position = afterWord;
      }

      return number ?? 0;
    }
  }

  scanner.position = start;
  return undefined;
}

function readDev(scanner: Scanner): number | undefined {
  const start = scanner.position;

  scanner.separator();

  if (scanner.take('dev')) {
    const afterWord = scanner.position;

    scanner.separator();

    const number = scanner.digits();

    if (number === undefined) {
      scanner.position = afterWord;
    }

    return number ?? 0;
  }

  scanner.position = start;
  return undefined;
}

/** The parts of a local label, or null when what follows the `+` is not one. */
function readLocal(scanner: Scanner): (number | string)[] | null {
  const parts: (number | string)[] = [];

  for (;;) {
    const start = scanner.position;

    while (isAlphanumeric(scanner.text.charCodeAt(scanner.position))) {
      scanner.position += 1;
    }

    const part = scanner.text.slice(start, scanner.position);

    if (part.length === 0 || part.length > 32 || parts.length >= MAX_LOCAL_PARTS) {
      return null;
    }

    parts.push(/^\d{1,15}$/u.test(part) ? Number(part) : part);

    if (!scanner.separator()) {
      return parts;
    }
  }
}

/** The one spelling of a version: what `packaging` prints, and what is sent, run and compared. */
export function formatVersion(version: Version): string {
  return (
    (version.epoch === 0 ? '' : `${String(version.epoch)}!`) +
    version.release.join('.') +
    (version.pre ? `${version.pre.letter}${String(version.pre.number)}` : '') +
    (version.post === undefined ? '' : `.post${String(version.post)}`) +
    (version.dev === undefined ? '' : `.dev${String(version.dev)}`) +
    (version.local ? `+${version.local.join('.')}` : '')
  );
}

/** The normalised spelling of version text, or undefined when it is not a version. */
export function normalizeVersion(text: string): string | undefined {
  const version = parseVersion(text);
  return version ? formatVersion(version) : undefined;
}

const BEFORE = Number.NEGATIVE_INFINITY;
const AFTER = Number.POSITIVE_INFINITY;
const PRE_RANK = { a: 0, b: 1, rc: 2 } as const;

/**
 * PEP 440's order. A dev release of nothing sorts below every pre-release of the same release; a
 * release with no pre-release sorts above its pre-releases; no post-release sorts below any; no dev
 * release sorts above any; and a local label sorts above the same version without one.
 */
export function compareParsed(left: Version, right: Version): number {
  return (
    left.epoch - right.epoch ||
    compareRelease(left.release, right.release) ||
    comparePair(preKey(left), preKey(right)) ||
    (left.post ?? BEFORE) - (right.post ?? BEFORE) ||
    compareNumbers(left.dev ?? AFTER, right.dev ?? AFTER) ||
    compareLocal(left.local, right.local)
  );
}

function compareNumbers(left: number, right: number): number {
  return left === right ? 0 : left < right ? -1 : 1;
}

/** Trailing zeros do not count: `1.0` and `1.0.0` are one release. */
export function compareRelease(left: readonly number[], right: readonly number[]): number {
  const length = Math.max(left.length, right.length);

  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);

    if (difference !== 0) {
      return difference;
    }
  }

  return 0;
}

function preKey(version: Version): readonly [number, number] {
  if (version.pre) {
    return [PRE_RANK[version.pre.letter], version.pre.number];
  }

  return version.post === undefined && version.dev !== undefined ? [BEFORE, 0] : [AFTER, 0];
}

function comparePair(left: readonly [number, number], right: readonly [number, number]): number {
  return compareNumbers(left[0], right[0]) || compareNumbers(left[1], right[1]);
}

/** A number sorts above a word, and a longer label above the label it starts with. */
function compareLocal(
  left: readonly (number | string)[] | undefined,
  right: readonly (number | string)[] | undefined,
): number {
  if (left === undefined || right === undefined) {
    return left === right ? 0 : left === undefined ? -1 : 1;
  }

  const length = Math.min(left.length, right.length);

  for (let index = 0; index < length; index += 1) {
    const a = left[index] as number | string;
    const b = right[index] as number | string;

    if (typeof a === 'number' && typeof b === 'number') {
      if (a !== b) {
        return a - b;
      }
    } else if (typeof a === 'string' && typeof b === 'string') {
      if (a !== b) {
        return a < b ? -1 : 1;
      }
    } else {
      return typeof a === 'number' ? 1 : -1;
    }
  }

  return left.length - right.length;
}

/** Orders version text; what cannot be read sorts first, and two such by their text. */
export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);

  if (!a || !b) {
    return a ? 1 : b ? -1 : left.localeCompare(right);
  }

  return Math.sign(compareParsed(a, b));
}

/** A pre-release or a dev release: what is offered only when asked for. */
export function isPrerelease(version: string): boolean {
  const parsed = parseVersion(version);
  return parsed !== undefined && (parsed.pre !== undefined || parsed.dev !== undefined);
}

/** The version without its local label, which is what an index and an advisory know it by. */
export function publicVersion(version: Version): Version {
  const { local: _local, ...rest } = version;
  return rest;
}
