/**
 * The two kinds of text that a message may carry and that may become part of an address or a
 * command: a package name and a version. Both are checked here, for the host and the webview alike.
 */

/** Longer than any name pub.dev holds (its longest is 64 characters); the manager's cap. */
export const MAX_NAME_LENGTH = 64;

/** Longer than any version pub.dev holds; a repository or a pubspec chooses the text. */
export const MAX_VERSION_LENGTH = 256;

const NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/u;

const IDENTIFIERS = String.raw`[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*`;

/** pub_semver's version, without anchors: the groups are major, minor, patch, pre-release, build. */
export const VERSION_PATTERN = String.raw`(\d+)\.(\d+)\.(\d+)(?:-(${IDENTIFIERS}))?(?:\+(${IDENTIFIERS}))?`;

const VERSION = new RegExp(`^${VERSION_PATTERN}$`, 'u');

/** Pub's rule for a package name (a Dart identifier of ASCII letters, digits and `_`). */
export function isValidPackageName(name: string): boolean {
  return name.length <= MAX_NAME_LENGTH && NAME.test(name);
}

/** A version pub_semver can read; whether its numbers fit is the host's `parseVersion` to say. */
export function isValidVersion(text: string): boolean {
  return text.length <= MAX_VERSION_LENGTH && VERSION.test(text);
}
