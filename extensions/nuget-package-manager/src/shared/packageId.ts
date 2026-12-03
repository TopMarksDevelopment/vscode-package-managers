const PACKAGE_ID_PATTERN = /^[A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*$/u;
const MAX_PACKAGE_ID_LENGTH = 100;

/** Matches NuGet's package identifier rules, which also rule out MSBuild item syntax. */
export function isValidPackageId(value: string): boolean {
  return value.length <= MAX_PACKAGE_ID_LENGTH && PACKAGE_ID_PATTERN.test(value);
}
