import type { PackageVulnerability } from './model';

/**
 * One advisory affecting several projects is still one vulnerability, so advisories are counted by
 * their link. Entries without a link cannot be matched to each other and each count separately.
 */
export function countAdvisories(vulnerabilities: readonly PackageVulnerability[]): number {
  return new Set(
    vulnerabilities.map(
      (vulnerability, index) => vulnerability.advisoryUrl ?? `unlinked:${String(index)}`,
    ),
  ).size;
}
