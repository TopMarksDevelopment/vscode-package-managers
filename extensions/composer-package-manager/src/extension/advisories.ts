import type { PackageVulnerability, VulnerabilitySeverity } from '../shared/model';
import { parseConstraint, satisfies } from './constraints';
import { parseVersion } from './versions';

/** One Packagist security advisory for a package, before it is checked against a version. */
export interface Advisory {
  /** A Composer constraint: `|` separates alternatives and `,` joins bounds. */
  readonly affectedVersions: string;
  readonly cve?: string;
  readonly id: string;
  readonly link?: string;
  readonly severity: VulnerabilitySeverity;
  readonly title: string;
}

export interface AdvisoryCheck {
  /** Advisories whose affected versions include the version. */
  readonly affecting: readonly Advisory[];
  /** Advisories that could not be checked, so the version is not cleared of them. */
  readonly unreadable: readonly Advisory[];
}

const SEVERITIES: Readonly<Record<string, VulnerabilitySeverity>> = {
  critical: 'critical',
  high: 'high',
  low: 'low',
  medium: 'moderate',
};

/** `severity` is optional in the API, so a missing or odd one is unknown rather than a guess. */
export function severityOf(value: unknown): VulnerabilitySeverity {
  return (typeof value === 'string' ? SEVERITIES[value.toLowerCase()] : undefined) ?? 'unknown';
}

/**
 * Re-checks every advisory against the version locally rather than trusting that the list holds only
 * what applies. A range that cannot be read is reported separately: it is neither a finding nor
 * evidence that the version is safe.
 */
export function checkAdvisories(version: string, advisories: readonly Advisory[]): AdvisoryCheck {
  const parsed = parseVersion(version);
  const affecting: Advisory[] = [];
  const unreadable: Advisory[] = [];

  for (const entry of advisories) {
    const range = parseConstraint(entry.affectedVersions);

    if (!parsed || !range) {
      unreadable.push(entry);
    } else if (satisfies(parsed, range)) {
      affecting.push(entry);
    }
  }

  return { affecting, unreadable };
}

export function toVulnerability(advisory: Advisory): PackageVulnerability {
  return {
    id: advisory.id,
    severity: advisory.severity,
    title: advisory.title,
    ...(advisory.link ? { advisoryUrl: advisory.link } : {}),
    ...(advisory.cve ? { cve: advisory.cve } : {}),
  };
}
