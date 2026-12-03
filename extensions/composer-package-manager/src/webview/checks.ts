import type { PackageInstall } from '../shared/model';

/**
 * What an install could not be checked for, and why. A gap that stops updates stops vulnerabilities
 * too, so the longer sentence covers both and the shorter one is only about advisories.
 */
export function uncheckedText(install: PackageInstall): string | undefined {
  return install.updateGap
    ? `Not checked for updates or vulnerabilities: ${install.updateGap}`
    : install.vulnerabilityGap
      ? `Not checked for vulnerabilities: ${install.vulnerabilityGap}`
      : undefined;
}

/**
 * A lockfile note that is a problem in its own right, such as a stale lock. A note that only says
 * why nothing could be compared is already the reason shown as "not checked", so it is not repeated.
 */
export function issueText(install: PackageInstall): string | undefined {
  return install.note && install.note !== install.updateGap ? install.note : undefined;
}

export function distinct(values: readonly (string | undefined)[]): string[] {
  return [...new Set(values.filter((value): value is string => value !== undefined))];
}
