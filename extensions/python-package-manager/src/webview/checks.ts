import type { PackageInstall } from '../shared/model';

/**
 * What an install could not be checked for, and why; never a reason to read the row as up to date or
 * free of advisories. A gap that stops updates stops advisories too (no locked version), so the
 * longer sentence covers both and the shorter one is only about advisories.
 */
export function uncheckedText(install: PackageInstall): string | undefined {
  return install.updateGap
    ? `Not checked for updates or vulnerabilities: ${install.updateGap}`
    : install.vulnerabilityGap
      ? `Not checked for vulnerabilities: ${install.vulnerabilityGap}`
      : undefined;
}

export { distinct, uncheckedNotices } from '../../../../src/family/webview/unchecked';
export type { UncheckedPackage } from '../../../../src/family/webview/unchecked';
