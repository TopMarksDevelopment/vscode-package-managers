/**
 * Go's rule for the characters of a module path, a little stricter than what `go` accepts locally
 * (it allows more in an import path): ASCII letters, digits and `-._~`, in elements split by `/`.
 * A path becomes part of a proxy address and of a command line, so nothing else passes, whatever a
 * `go.mod` wrote.
 */
const PATH_ELEMENT = /^[A-Za-z0-9._~-]+$/u;

const MAX_PATH = 512;
const MAX_VERSION = 128;

const NUMBER = '(?:0|[1-9]\\d{0,9})';
const PRERELEASE_IDENTIFIER = '(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)';
const BUILD_IDENTIFIER = '[0-9A-Za-z-]+';

/**
 * A module version: `v`, three numbers without a leading zero, an optional pre-release whose
 * numeric identifiers have none either, and optional build metadata (`+incompatible` is one).
 * `v1`, `v1.2`, `1.0.0`, `V1.0.0` and `v1.0.0-01` are what Go's own sort dropped or kept only as
 * text, and none of them is a version a command can take. Every part is bounded and the pieces
 * cannot overlap, so a match takes time that grows with the text.
 */
const VERSION = new RegExp(
  `^v${NUMBER}\\.${NUMBER}\\.${NUMBER}` +
    `(?:-${PRERELEASE_IDENTIFIER}(?:\\.${PRERELEASE_IDENTIFIER})*)?` +
    `(?:\\+${BUILD_IDENTIFIER}(?:\\.${BUILD_IDENTIFIER})*)?$`,
  'u',
);

/**
 * Whether text is a module path as a `go.mod` can write it: a replaced module in a monorepo may be
 * named `myapp/lib`, with no dot. Nothing that is not one reaches a proxy or a command; that is
 * `isValidLookupPath`.
 */
export function isValidModulePath(path: string): boolean {
  if (path.length === 0 || path.length > MAX_PATH || path.startsWith('-')) {
    return false;
  }

  return path.split('/').every((element) => isPathElement(element));
}

/**
 * A module path a proxy could serve: the first element has a dot (`github.com`, `example.test`),
 * which is how Go tells a module from the standard library, and does not start with one.
 */
export function isValidLookupPath(path: string): boolean {
  if (!isValidModulePath(path)) {
    return false;
  }

  const first = path.split('/', 1)[0] ?? '';
  return first.includes('.') && !first.startsWith('.');
}

export function isValidVersion(version: string): boolean {
  return version.length <= MAX_VERSION && VERSION.test(version);
}

/**
 * The module proxy protocol writes an upper-case letter as `!` and its lower case, because a file
 * system may not tell `Cap` from `cap`. Throws for text that is not a module path, so nothing else
 * reaches an address.
 */
export function escapeModulePath(path: string): string {
  if (!isValidModulePath(path)) {
    throw new Error(`${path.slice(0, 64)} is not a valid module path.`);
  }

  return path.replace(/[A-Z]/gu, (letter) => `!${letter.toLowerCase()}`);
}

function isPathElement(element: string): boolean {
  return (
    PATH_ELEMENT.test(element) &&
    !element.startsWith('.') &&
    !element.endsWith('.') &&
    !element.includes('..')
  );
}
