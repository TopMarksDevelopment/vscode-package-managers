/**
 * The `rust-version` of a package or of a version in the index, as Cargo reads it: one to three
 * numbers (`1`, `1.85`, `1.85.0`), a missing part being zero. A pre-release, build text, a
 * requirement and a leading zero are refused, and so is a leading `v`.
 */
export type RustVersion = readonly [number, number, number];

const MAX_LENGTH = 32;

export function parseRustVersion(text: string): RustVersion | undefined {
  const trimmed = text.trim();

  if (trimmed.length === 0 || trimmed.length > MAX_LENGTH) {
    return undefined;
  }

  const parts = trimmed.split('.');

  if (parts.length > 3 || !parts.every((part) => /^(?:0|[1-9]\d{0,8})$/u.test(part))) {
    return undefined;
  }

  const [major = 0, minor = 0, patch = 0] = parts.map(Number);

  return [major, minor, patch];
}

export function compareRustVersions(left: RustVersion, right: RustVersion): number {
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);

    if (difference !== 0) {
      return Math.sign(difference);
    }
  }

  return 0;
}

/**
 * Whether a version that declares `required` is out of reach of a project that declares `project`.
 * Undefined when either cannot be read, which is never taken to mean it fits or does not.
 */
export function needsNewerRust(required: string, project: string): boolean | undefined {
  const need = parseRustVersion(required);
  const have = parseRustVersion(project);

  return need && have ? compareRustVersions(need, have) > 0 : undefined;
}
