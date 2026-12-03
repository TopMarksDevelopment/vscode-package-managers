import { auditKey } from '../../../../src/family/extension/auditResults';
import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { highestSeverity } from '../../../../src/family/severity';
import type {
  InstalledPackage,
  LookupStatus,
  PackageInstall,
  PackageVulnerability,
} from '../shared/model';
import type { Finding } from './advisories';
import type { ArtifactLookup } from './packageChecks';
import { findUpdate, versionGap } from './updates';
import { compareVersions } from './versions';

/**
 * What the lookups and the advisory check found, put on each package the POMs declare. An artifact
 * that could not be looked up or checked says why on the install and is never read as up to date or
 * as having no vulnerabilities.
 */
export function withChecks(
  packages: readonly InstalledPackage[],
  lookups: ReadonlyMap<string, ArtifactLookup>,
  audits: ReadonlyMap<string, AuditResult>,
  includePrerelease: boolean,
  trusted: boolean,
  /** Where versions were asked, in words: "Maven Central", or the repositories the settings name. */
  where = 'Maven Central',
): InstalledPackage[] {
  return packages.map((entry) => {
    const lookup = lookups.get(entry.id);
    const installs = entry.installs.map((install) =>
      checkedInstall(entry.id, install, lookup, audits, { includePrerelease, trusted, where }),
    );
    const severity = highestSeverity(installs.flatMap((install) => install.vulnerabilities));
    const updateVersion = installs
      .flatMap((install) => (install.updateVersion ? [install.updateVersion] : []))
      .sort((left, right) => compareVersions(right, left))[0];

    return {
      ...entry,
      installs,
      lookup: (lookup?.status ?? 'notAsked') satisfies LookupStatus,
      ...(lookup?.status === 'failed' || lookup?.status === 'skipped'
        ? { lookupMessage: lookup.message }
        : {}),
      ...(lookup?.status === 'notFound'
        ? { lookupMessage: `${entry.id} was not found on ${where}.` }
        : {}),
      ...(severity === undefined ? {} : { highestSeverity: severity }),
      ...(updateVersion === undefined ? {} : { updateVersion }),
    };
  });
}

function checkedInstall(
  id: string,
  install: PackageInstall,
  lookup: ArtifactLookup | undefined,
  audits: ReadonlyMap<string, AuditResult>,
  options: {
    readonly includePrerelease: boolean;
    readonly trusted: boolean;
    readonly where: string;
  },
): PackageInstall {
  const { includePrerelease, trusted, where } = options;
  const version = install.version;
  const gap = versionGap(version);
  const update =
    gap === undefined && version !== undefined && lookup?.status === 'found'
      ? findUpdate({ baseline: version, includePrerelease, versions: lookup.listing.versions })
      : undefined;
  const audit =
    gap === undefined && version !== undefined ? audits.get(auditKey(id, version)) : undefined;
  const checked = audit?.status === 'checked' ? audit : undefined;
  const updateGap = gap ?? lookupGap(id, lookup, where);
  const vulnerabilityGap = gap ?? advisoryGap(id, lookup, audit, trusted, where);

  return {
    ...install,
    vulnerabilities: checked ? checked.findings.map(vulnerabilityOf) : [],
    ...(update === undefined ? {} : { updateVersion: update }),
    ...(update !== undefined || updateGap === undefined ? {} : { updateGap }),
    ...(vulnerabilityGap === undefined ? {} : { vulnerabilityGap }),
  };
}

/** Why an update could not be looked for, when it could not: said, never read as up to date. */
function lookupGap(
  id: string,
  lookup: ArtifactLookup | undefined,
  where: string,
): string | undefined {
  return lookup?.status === 'failed' || lookup?.status === 'skipped'
    ? lookup.message
    : lookup?.status === 'notFound'
      ? `${id} is not on ${where}, so there is nothing to compare its version with.`
      : undefined;
}

function advisoryGap(
  id: string,
  lookup: ArtifactLookup | undefined,
  audit: AuditResult | undefined,
  trusted: boolean,
  where: string,
): string | undefined {
  if (lookup?.status === 'skipped') {
    return `${lookup.message} Nothing about it is sent to the advisory database either.`;
  }

  if (lookup?.status === 'notFound') {
    return `${id} is not on ${where}, and only what Maven Central itself lists is sent to the advisory database.`;
  }

  if (lookup?.status === 'failed') {
    return `${where === 'Maven Central' ? 'Maven Central' : 'The repositories'} could not say whether ${where === 'Maven Central' ? 'it holds' : 'they hold'} ${id}, and only what Maven Central itself lists is sent to the advisory database. ${lookup.message}`;
  }

  if (lookup?.status === 'found' && !lookup.listing.onCentral) {
    return `${id} was found on ${where}, not on Maven Central itself, so it is not sent to the advisory database: a mirror or a private repository also serves names that are not public.`;
  }

  if (audit === undefined && !trusted) {
    return 'The workspace is not trusted, so no artifact is sent to the advisory database.';
  }

  if (audit?.status === 'failed') {
    return audit.message;
  }

  if (audit?.status === 'incomplete') {
    return 'The advisory database gave an answer that cannot be taken as the whole.';
  }

  return audit?.status === 'checked' && audit.unreadable.length > 0
    ? `Could not check this version against ${audit.unreadable.join(', ')}.`
    : undefined;
}

function vulnerabilityOf(finding: Finding): PackageVulnerability {
  return {
    aliases: finding.aliases,
    id: finding.id,
    severity: finding.severity,
    title: finding.title,
    ...(finding.cve === undefined ? {} : { cve: finding.cve }),
    ...(finding.url === undefined ? {} : { advisoryUrl: finding.url }),
  };
}
