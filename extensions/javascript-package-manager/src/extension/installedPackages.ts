import type {
  InstalledPackage,
  LookupStatus,
  PackageInstall,
  PackageVulnerability,
  ProjectSummary,
  VulnerabilitySeverity,
} from '../shared/model';
import type { RegistryVersion } from './versions';
import {
  baselineOf,
  compareVersionsDescending,
  findUpdate,
  floorOf,
  isRegistryRange,
  VSCODE_TYPES,
  vscodeTypesCeiling,
  vscodeVersionOf,
  withinCeiling,
} from './versions';

/** What the registry reported for one package name. */
export interface PackageLookup {
  /** Advisories keyed by the installed version they were checked for. */
  readonly advisories?: ReadonlyMap<string, readonly PackageVulnerability[]>;
  readonly auditError?: string;
  readonly deprecated?: string;
  readonly description?: string;
  readonly latest?: string;
  readonly message?: string;
  readonly status: LookupStatus;
  readonly versions: readonly RegistryVersion[];
}

/** Said of a package whose installed version nothing says, so no update or advisory is claimed. */
export const NO_INSTALLED_VERSION =
  'Not checked for updates or vulnerabilities: no lockfile or installed copy says which version is installed, and the range allows more than one. Install the dependencies, or pin the version.';

const SEVERITY_ORDER: readonly VulnerabilitySeverity[] = [
  'critical',
  'high',
  'moderate',
  'low',
  'unknown',
];

/** Groups direct dependencies by package name across projects and applies registry knowledge. */
export function buildInstalledPackages(
  projects: readonly ProjectSummary[],
  lookups: ReadonlyMap<string, PackageLookup>,
  includePrerelease: boolean,
): InstalledPackage[] {
  const byName = new Map<string, { project: ProjectSummary; index: number }[]>();

  for (const project of projects) {
    project.packages.forEach((reference, index) => {
      const entries = byName.get(reference.name) ?? [];
      entries.push({ index, project });
      byName.set(reference.name, entries);
    });
  }

  return [...byName.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, entries]) => buildPackage(name, entries, lookups.get(name), includePrerelease));
}

function buildPackage(
  name: string,
  entries: readonly { project: ProjectSummary; index: number }[],
  lookup: PackageLookup | undefined,
  includePrerelease: boolean,
): InstalledPackage {
  const built = entries.map(({ index, project }) =>
    buildInstall(
      project,
      project.packages[index] as ProjectSummary['packages'][number],
      lookup,
      includePrerelease,
    ),
  );
  const installs =
    name === VSCODE_TYPES ? withEngineLimits(built, entries, consolidationTarget(built)) : built;
  const updates = installs.flatMap((install) =>
    install.updateVersion ? [install.updateVersion] : [],
  );
  const updateVersion = updates.sort(compareVersionsDescending)[0];
  const vulnerabilities = installs.flatMap((install) => install.vulnerabilities);
  const highestSeverity = SEVERITY_ORDER.find((severity) =>
    vulnerabilities.some((vulnerability) => vulnerability.severity === severity),
  );
  const ranges = [...new Set(installs.map((install) => install.range))].sort(
    compareVersionsDescending,
  );
  const consolidation = consolidationTarget(installs);
  const unchecked = installs.filter((install) => install.baseline === undefined).length;
  const versionUnknown = installs.some(
    (install) => install.baseline === undefined && !install.updateBlockedReason,
  );
  const gap = lookup?.auditError
    ? `Vulnerabilities could not be checked: ${lookup.auditError}`
    : unchecked > 0 && unchecked === installs.length
      ? versionUnknown
        ? NO_INSTALLED_VERSION
        : 'Not checked for vulnerabilities: the declared version is not a registry version.'
      : undefined;

  return {
    consolidationNeeded: consolidation !== undefined,
    id: name,
    installs,
    lookup: lookup?.status ?? 'pending',
    ranges,
    ...(consolidation ? { consolidationVersion: consolidation } : {}),
    ...(lookup?.deprecated ? { deprecated: lookup.deprecated } : {}),
    ...(lookup?.description ? { description: lookup.description } : {}),
    ...(highestSeverity ? { highestSeverity } : {}),
    ...(lookup?.latest ? { latestVersion: lookup.latest } : {}),
    ...(lookup?.message ? { lookupMessage: lookup.message } : {}),
    ...(updateVersion ? { updateVersion } : {}),
    ...(gap ? { vulnerabilityCheckGap: gap } : {}),
  };
}

function buildInstall(
  project: ProjectSummary,
  reference: ProjectSummary['packages'][number],
  lookup: PackageLookup | undefined,
  includePrerelease: boolean,
): PackageInstall {
  const baseline = baselineOf(reference.range, reference.resolved, reference.resolvedFrom);
  const registryRange = isRegistryRange(reference.range);
  const blocked = project.writeBlockedReason
    ? project.writeBlockedReason
    : reference.kind === 'peer'
      ? 'Peer dependencies are edited in package.json.'
      : undefined;
  const engine =
    reference.name === VSCODE_TYPES ? vscodeTypesCeiling(project.vscodeEngine) : undefined;
  const updateBlocked =
    blocked ??
    (registryRange ? undefined : `${reference.range} is not a registry version range.`) ??
    engine?.invalid;
  const checkable = baseline && !updateBlocked && lookup?.status === 'found';
  const updateVersion = checkable
    ? findUpdate(baseline.version, lookup.versions, includePrerelease, engine?.ceiling)
    : undefined;
  // What would be offered without the engine's cap: said when it is newer than what is offered.
  const uncapped =
    checkable && engine?.ceiling
      ? findUpdate(baseline.version, lookup.versions, includePrerelease)
      : undefined;
  const updateCapNote =
    uncapped && engine?.ceiling && uncapped !== updateVersion
      ? `${VSCODE_TYPES} ${uncapped} needs VS Code ${vscodeVersionOf(uncapped)}; engines.vscode in ${project.name} allows ${engine.ceiling.allows}, so ${updateVersion ? `${updateVersion} is offered instead` : 'no update is offered'}.`
      : undefined;
  const vulnerabilities = baseline ? (lookup?.advisories?.get(baseline.version) ?? []) : [];
  const declaredVersion = baseline?.version ?? floorOf(reference.range);

  return {
    kind: reference.kind,
    projectName: project.name,
    projectUri: project.uri,
    range: reference.range,
    vulnerabilities,
    ...(baseline ? { baseline: baseline.version, baselineSource: baseline.source } : {}),
    ...(declaredVersion ? { declaredVersion } : {}),
    ...(blocked ? { removeBlockedReason: blocked } : {}),
    ...(updateBlocked ? { updateBlockedReason: updateBlocked } : {}),
    ...(updateCapNote ? { updateCapNote } : {}),
    ...(updateVersion ? { updateVersion } : {}),
  };
}

/**
 * A project whose `engines.vscode` allows an older VS Code than the version the package is
 * consolidated on is not moved to it: those types would describe API its oldest VS Code lacks.
 */
function withEngineLimits(
  installs: readonly PackageInstall[],
  entries: readonly { project: ProjectSummary }[],
  target: string | undefined,
): PackageInstall[] {
  return installs.map((install, index) => {
    const project = entries[index]?.project;
    const { ceiling } = vscodeTypesCeiling(project?.vscodeEngine);

    return target &&
      ceiling &&
      project &&
      install.declaredVersion !== target &&
      !withinCeiling(target, ceiling)
      ? {
          ...install,
          consolidateBlockedReason: `${VSCODE_TYPES} ${target} needs VS Code ${vscodeVersionOf(target)}; engines.vscode in ${project.name} allows ${ceiling.allows}.`,
        }
      : install;
  });
}

/**
 * Consolidation aligns projects on the highest version they already use. Only registry ranges that
 * differ are worth aligning, and only where at least one project can actually be changed.
 */
function consolidationTarget(installs: readonly PackageInstall[]): string | undefined {
  const comparable = installs.filter(
    (install) => isRegistryRange(install.range) && install.declaredVersion,
  );
  const distinct = new Set(comparable.map((install) => install.range));

  if (distinct.size < 2) {
    return undefined;
  }

  const highest = comparable
    .map((install) => install.declaredVersion as string)
    .sort(compareVersionsDescending)[0];
  const needsChange = comparable.some(
    (install) => install.declaredVersion !== highest && !install.updateBlockedReason,
  );

  return needsChange ? highest : undefined;
}
