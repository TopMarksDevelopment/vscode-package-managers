import type {
  DependencyReference,
  InstalledPackage,
  PackageInstall,
  PackageVulnerability,
  ProjectSummary,
} from '../shared/model';
import { compareVulnerabilities, highestSeverity } from '../../../../src/family/severity';
import { abandonedNotice } from './abandoned';
import { checkAdvisories, toVulnerability } from './advisories';
import { annotateInstalls, assessConsolidation } from './consolidation';
import type { PackageLookup } from './lookups';
import { findUpdate, updateNote, updateRoute } from './updates';
import { compareVersionTextsDescending } from './versions';

const NO_LOCK = 'No composer.lock, so no installed version is known.';
const NO_VERSION = 'No installed version is known.';
const PACKAGIST_OFF = 'Packagist is switched off in this project.';

/** Groups every project's direct dependencies by package name, in name order. */
export function buildInstalledPackages(
  projects: readonly ProjectSummary[],
  lookups: ReadonlyMap<string, PackageLookup>,
  includePrerelease: boolean,
): InstalledPackage[] {
  const byName = new Map<string, PackageInstall[]>();
  const lockSources = new Map<string, PackageSource>();

  for (const project of projects) {
    for (const dependency of project.packages) {
      const installs = byName.get(dependency.name) ?? [];
      installs.push(
        buildInstall(project, dependency, lookups.get(dependency.name), includePrerelease),
      );
      byName.set(dependency.name, installs);

      const source = lockSources.get(dependency.name);
      lockSources.set(dependency.name, {
        abandoned: source?.abandoned ?? dependency.abandoned,
        description: source?.description ?? dependency.description,
      });
    }
  }

  return [...byName.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([id, installs]) =>
      buildPackage(id, installs, lookups.get(id), lockSources.get(id) ?? {}),
    );
}

interface PackageSource {
  abandoned?: string | undefined;
  description?: string | undefined;
}

function buildPackage(
  id: string,
  installs: readonly PackageInstall[],
  lookup: PackageLookup | undefined,
  fromLock: PackageSource,
): InstalledPackage {
  const updateVersion = installs
    .flatMap((install) => (install.updateVersion ? [install.updateVersion] : []))
    .sort(compareVersionTextsDescending)[0];
  const severity = highestSeverity(installs.flatMap((install) => install.vulnerabilities));
  // Packagist's word is the current one; a lock written before a package was abandoned still says not.
  const latest = lookup?.releases[0]?.abandoned;
  const abandoned = latest ? abandonedNotice(latest) : fromLock.abandoned;
  const consolidation = assessConsolidation(installs);

  return {
    id,
    installs: annotateInstalls(installs, consolidation),
    lookup: lookup?.status ?? 'pending',
    ...(abandoned ? { abandoned } : {}),
    ...(consolidation ? { consolidation } : {}),
    ...(fromLock.description ? { description: fromLock.description } : {}),
    ...(severity ? { highestSeverity: severity } : {}),
    ...(lookup?.message ? { lookupMessage: lookup.message } : {}),
    ...(updateVersion ? { updateVersion } : {}),
  };
}

function buildInstall(
  project: ProjectSummary,
  dependency: DependencyReference,
  lookup: PackageLookup | undefined,
  includePrerelease: boolean,
): PackageInstall {
  const base = {
    constraint: dependency.constraint,
    kind: dependency.kind,
    local: dependency.local,
    projectName: project.name,
    projectUri: project.uri,
    ...(dependency.baseline ? { baseline: dependency.baseline } : {}),
    ...(dependency.changeBlockedReason
      ? { changeBlockedReason: dependency.changeBlockedReason }
      : {}),
    ...(dependency.locked ? { locked: dependency.locked } : {}),
    ...(dependency.note ? { note: dependency.note } : {}),
  };
  const gap = checkGap(project, dependency, lookup);

  // Without a baseline, or without an answer from Packagist, nothing is compared. Each gap says
  // why, so the row is never read as "up to date" or "no vulnerabilities".
  if (gap || !dependency.baseline || lookup?.status !== 'found') {
    return {
      ...base,
      vulnerabilities: [],
      ...(gap ? { updateGap: gap, vulnerabilityGap: gap } : {}),
    };
  }

  const updateVersion = findUpdate(dependency.baseline, lookup.releases, includePrerelease);
  const note = updateVersion
    ? updateNote(dependency.constraint, updateVersion, dependency.baseline)
    : undefined;
  const { vulnerabilities, gap: vulnerabilityGap } = vulnerabilitiesOf(dependency.baseline, lookup);

  return {
    ...base,
    vulnerabilities,
    ...(note ? { updateNote: note } : {}),
    ...(updateVersion
      ? {
          updateRoute: updateRoute(dependency.constraint, updateVersion, dependency.baseline),
          updateVersion,
        }
      : {}),
    ...(vulnerabilityGap ? { vulnerabilityGap } : {}),
  };
}

/** Why nothing about this install could be looked up, or undefined when it can be (or is pending). */
function checkGap(
  project: ProjectSummary,
  dependency: DependencyReference,
  lookup: PackageLookup | undefined,
): string | undefined {
  if (!dependency.baseline) {
    return dependency.note ?? (project.hasLock ? NO_VERSION : NO_LOCK);
  }

  if (project.packagistDisabled) {
    return PACKAGIST_OFF;
  }

  return lookup && lookup.status !== 'found'
    ? (lookup.message ?? `Packagist could not be asked about this package (${lookup.status}).`)
    : undefined;
}

function vulnerabilitiesOf(
  baseline: string,
  lookup: PackageLookup,
): { readonly gap?: string; readonly vulnerabilities: PackageVulnerability[] } {
  // Only Packagist's advisories are read, so a package a private repository supplied is unchecked.
  if (!lookup.onPackagist) {
    return {
      gap: `Supplied by ${lookup.from?.join(', ') ?? 'another repository'}, which this manager reads no advisories from.`,
      vulnerabilities: [],
    };
  }

  if (lookup.auditError) {
    return {
      gap: `Advisories could not be fetched: ${lookup.auditError}`,
      vulnerabilities: [],
    };
  }

  // Advisories are fetched after the releases, so none yet means not asked, not none found.
  if (!lookup.advisories) {
    return { vulnerabilities: [] };
  }

  const { affecting, unreadable } = checkAdvisories(baseline, lookup.advisories);
  const vulnerabilities = affecting.map(toVulnerability).sort(compareVulnerabilities);

  return {
    vulnerabilities,
    ...(unreadable.length > 0
      ? {
          gap: `Could not read the affected versions of ${unreadable.map((entry) => entry.id).join(', ')}, so ${unreadable.length === 1 ? 'it was' : 'they were'} not checked.`,
        }
      : {}),
  };
}
