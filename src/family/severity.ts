/** CVSS's names, with `medium` shown as `moderate`, and a missing or unreadable one as `unknown`. */
export type Severity = 'critical' | 'high' | 'low' | 'moderate' | 'unknown';

/** Most severe first: the order a package's vulnerabilities are listed in and its mark is chosen by. */
export const SEVERITY_ORDER: readonly Severity[] = [
  'critical',
  'high',
  'moderate',
  'low',
  'unknown',
];

/** The part of a manager's vulnerability that ordering and grouping read. */
export interface Ranked {
  readonly id: string;
  readonly severity: Severity;
}

export function compareVulnerabilities(left: Ranked, right: Ranked): number {
  return (
    SEVERITY_ORDER.indexOf(left.severity) - SEVERITY_ORDER.indexOf(right.severity) ||
    left.id.localeCompare(right.id)
  );
}

/** The most severe of the vulnerabilities, or undefined when there are none. */
export function highestSeverity(vulnerabilities: readonly Ranked[]): Severity | undefined {
  return SEVERITY_ORDER.find((severity) =>
    vulnerabilities.some((vulnerability) => vulnerability.severity === severity),
  );
}

/** One entry per advisory, because one advisory can affect the same package in several projects. */
export function distinctVulnerabilities<Vulnerability extends Ranked>(
  vulnerabilities: readonly Vulnerability[],
): Vulnerability[] {
  return [...new Map(vulnerabilities.map((entry) => [entry.id, entry])).values()].sort(
    compareVulnerabilities,
  );
}
