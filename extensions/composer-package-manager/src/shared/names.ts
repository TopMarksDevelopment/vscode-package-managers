const MAX_NAME = 255;
const PACKAGE_NAME = /^[a-z0-9](?:[_.-]?[a-z0-9]+)*\/[a-z0-9](?:(?:[_.]|-{1,2})?[a-z0-9]+)*$/u;
const RELEASE = String.raw`v?[0-9]{1,10}(?:\.[0-9]{1,10}){0,3}(?:-(?:alpha|beta|RC|patch|a|b|p|pl)\.?[0-9]{0,10})?`;
const VERSION = new RegExp(`^${RELEASE}$`, 'iu');
const WILDCARD = String.raw`v?[0-9]{1,10}(?:\.[0-9]{1,10}){0,2}\.\*`;
const CONSTRAINT = new RegExp(String.raw`^(?:\*|${WILDCARD}|[\^~]?${RELEASE})$`, 'iu');
// Not all digits: Composer takes a number as a position in a list of repositories, not a name.
const REPOSITORY_ID = /^(?!\d+$)[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const PACKAGIST_ID = /^packagist(?:\.org)?$/iu;

/**
 * Composer's own rule for package names: lowercase `vendor/name`. Names also become command
 * arguments, so the pattern excludes everything a shell or an option parser could treat specially.
 */
export function isValidPackageName(name: string): boolean {
  return name.length <= MAX_NAME && PACKAGE_NAME.test(name);
}

/** A concrete release (`1.2.3`, `v1.2.3`, `1.2.3.4`, `1.0.0-RC1`), never a constraint or a branch. */
export function isValidVersion(version: string): boolean {
  return VERSION.test(version);
}

/**
 * The few constraints that may become a command argument: an exact release, a caret or tilde on
 * one, or a wildcard. Nothing with `<`, `>`, `|`, a space or a comma, which is what keeps the
 * Windows quoting rule in the design true.
 */
export function isValidConstraint(constraint: string): boolean {
  return CONSTRAINT.test(constraint);
}

/**
 * What a repository may be called when `composer config repositories.<id>` names it. The pattern is
 * narrower than Composer's, so that an id is never an option, never needs quoting, and never
 * reads as a position.
 */
export function isValidRepositoryId(id: string): boolean {
  return REPOSITORY_ID.test(id);
}

/** The kinds of repository the view adds: the ones whose address Composer takes unread. */
export const REPOSITORY_TYPES = ['composer', 'vcs', 'path'] as const;

export type RepositoryType = (typeof REPOSITORY_TYPES)[number];

export function isRepositoryType(value: unknown): value is RepositoryType {
  return REPOSITORY_TYPES.some((type) => type === value);
}

/** Ids Composer gives Packagist, which a repository must not take over or be added under. */
export function isReservedRepositoryId(id: string): boolean {
  return PACKAGIST_ID.test(id);
}
