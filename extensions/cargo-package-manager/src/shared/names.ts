/**
 * crates.io's rule for a crate name, which is stricter than what Cargo accepts locally: ASCII
 * letters, digits, `-` and `_`, starting with a letter, at most 64 long. A name becomes part of an
 * index path and an API address, so nothing else passes, whatever a manifest wrote.
 */
const CRATE_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u;

/** A semver 2.0 version, as crates.io publishes them, of a length a message can carry. */
const VERSION =
  /^(?:0|[1-9]\d{0,9})\.(?:0|[1-9]\d{0,9})\.(?:0|[1-9]\d{0,9})(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;

const MAX_VERSION = 64;

/**
 * A requirement Consolidate writes, as `cargo add name@requirement` takes it and writes it back
 * verbatim: one optional `^`, `~` or `=`, then one to three numbers, and a pre-release only after
 * all three. No comma, comparison operator or wildcard, no space, nothing that starts with `-`.
 */
const REQUIREMENT =
  /^[\^~=]?(?:(?:0|[1-9]\d{0,9})(?:\.(?:0|[1-9]\d{0,9})){0,2}|(?:0|[1-9]\d{0,9})\.(?:0|[1-9]\d{0,9})\.(?:0|[1-9]\d{0,9})-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)$/u;

/**
 * A registry name this view writes: Cargo's rule (seen with Cargo 1.97.0: not a digit first, no
 * `.`), in ASCII, so it is a bare TOML key and part of an environment variable's name. `crates-io`
 * is Cargo's own name for crates.io and is refused, as reading like crates.io.
 */
const REGISTRY_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u;

export function isValidRegistryName(name: string): boolean {
  return REGISTRY_NAME.test(name) && name !== 'crates-io';
}

/**
 * A `[target.…]` key this view passes to Cargo as `--target=<key>`, which Cargo matches exactly
 * (seen with Cargo 1.97.0: `cfg( unix )` made a new table beside `cfg(unix)`): a target triple, or a
 * `cfg(…)` of identifiers, `=`, quoted values, commas, spaces and parentheses. Anything else is the
 * repository's text and is not passed on.
 */
const TARGET_TRIPLE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/u;
const TARGET_CFG = /^cfg\([A-Za-z0-9_ ,()="\-.]{1,250}\)$/u;

export function isValidTarget(target: string): boolean {
  return TARGET_TRIPLE.test(target) || TARGET_CFG.test(target);
}

export function isValidCrateName(name: string): boolean {
  return CRATE_NAME.test(name);
}

export function isValidRequirement(requirement: string): boolean {
  return requirement.length <= MAX_VERSION && REQUIREMENT.test(requirement);
}

export function isValidVersion(version: string): boolean {
  return version.length <= MAX_VERSION && VERSION.test(version);
}

/**
 * Where a crate's file is in a sparse index: `1/a`, `2/ab`, `3/a/abc`, then `se/rd/serde`, all in
 * lower case. Throws for a name that is not a crate name, so no other text reaches a path.
 */
export function indexPath(name: string): string {
  if (!isValidCrateName(name)) {
    throw new Error(`${name.slice(0, 64)} is not a valid crate name.`);
  }

  const lower = name.toLowerCase();

  switch (lower.length) {
    case 1:
      return `1/${lower}`;
    case 2:
      return `2/${lower}`;
    case 3:
      return `3/${lower.slice(0, 1)}/${lower}`;
    default:
      return `${lower.slice(0, 2)}/${lower.slice(2, 4)}/${lower}`;
  }
}
