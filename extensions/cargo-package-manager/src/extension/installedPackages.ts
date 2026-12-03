import type {
  DependencyReference,
  InformationalAdvisory,
  InstalledPackage,
  LookupStatus,
  PackageInstall,
  PackageVulnerability,
  ProjectSummary,
} from '../shared/model';
import { highestSeverity as severityOf } from '../../../../src/family/severity';
import { auditKey } from '../../../../src/family/extension/auditResults';
import { removeBlockReason, requirementBlockReason } from './changeGuards';
import { annotateInstalls, assessConsolidation } from './consolidation';
import { lookupKey } from './lookupKey';
import type { AuditResult } from '../../../../src/family/extension/auditResults';
import type { Release } from './updates';
import { findUpdate } from './updates';
import { compareVersions } from './versions';

/**
 * What asking crates.io about a crate found. A crate with a locked version is asked about in the
 * background, and any crate when it is opened; most others have none, which is `notAsked` and says
 * nothing about them.
 */
export type CrateLookup =
  | {
      readonly description?: string;
      readonly releases: readonly Release[];
      readonly status: 'found';
    }
  | { readonly message: string; readonly status: 'failed' }
  | { readonly status: 'notFound' }
  | { readonly status: 'pending' }
  | { readonly message: string; readonly status: 'skipped' };

const NO_LOCK = 'No Cargo.lock, so no installed version is known.';
const NO_VERSION = 'No installed version is known.';
const LOCAL =
  'A path or git crate has no published version, so no advisory database can be asked about it.';
const INCOMPLETE =
  'OSV has more advisories for this version than one answer holds, so it was not fully checked.';
const UNTRUSTED = 'The workspace is not trusted, so no crate is sent to the advisory database.';

/**
 * The Installed list: every declaration of every project, grouped by the crate's real name, so a
 * renamed dependency and the plain one are the same row. A yanked mark and an update are given only
 * to a baseline of a declaration that crates.io was asked about, since a skipped one may come from
 * elsewhere, and a crate that has not been answered yet has neither and no gap.
 */
export function buildInstalledPackages(
  projects: readonly ProjectSummary[],
  lookups: ReadonlyMap<string, CrateLookup>,
  audits: ReadonlyMap<string, AuditResult>,
  includePrerelease: boolean,
  /** The advisories each project's `audit.toml` files ignore, by id, with the file that does. */
  ignoredFor: (project: ProjectSummary) => ReadonlyMap<string, string> | undefined = () =>
    undefined,
  /** Until it is, OSV is not asked, and an install without an answer says so. */
  trusted = true,
): InstalledPackage[] {
  const declarations = new Map<
    string,
    { project: ProjectSummary; reference: DependencyReference }[]
  >();

  for (const project of projects) {
    for (const reference of project.packages) {
      const list = declarations.get(reference.name);

      if (list) {
        list.push({ project, reference });
      } else {
        declarations.set(reference.name, [{ project, reference }]);
      }
    }
  }

  return [...declarations.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([id, entries]) => {
      // Each declaration is asked of the registry it names, so each has its own lookup; the row
      // speaks for the first one that is asked at all, else for crates.io's.
      const lookupOf = (reference: DependencyReference): CrateLookup | undefined =>
        lookups.get(lookupKey(reference.name, reference.registryId));
      const asked = entries.find(
        ({ reference }) =>
          reference.skippedReason === undefined && lookupOf(reference) !== undefined,
      );
      const lookup = asked ? lookupOf(asked.reference) : lookups.get(id);
      const built = entries.map(({ project, reference }) =>
        withIgnored(
          buildInstall(project, reference, lookupOf(reference), audits, includePrerelease, trusted),
          ignoredFor(project),
        ),
      );
      const consolidation = assessConsolidation(built);
      const installs = annotateInstalls(built, consolidation);
      const skipped = entries.every(({ reference }) => reference.skippedReason !== undefined);
      const status: LookupStatus = skipped ? 'skipped' : (lookup?.status ?? 'notAsked');
      const message = skipped
        ? entries[0]?.reference.skippedReason
        : lookup?.status === 'failed' || lookup?.status === 'skipped'
          ? lookup.message
          : lookup?.status === 'notFound'
            ? `${id} was not found on crates.io.`
            : undefined;
      const yanked = yankedNotice(installs);
      const informational = informationalNotice(installs);
      const ignoredNotice = ignoredAdvisoriesNotice(installs);
      const highestSeverity = severityOf(installs.flatMap((install) => install.vulnerabilities));
      const updateVersion = installs
        .flatMap((install) => (install.updateVersion ? [install.updateVersion] : []))
        .sort((left, right) => compareVersions(right, left))[0];

      return {
        id,
        installs,
        lookup: status,
        ...(consolidation === undefined ? {} : { consolidation }),
        ...(lookup?.status === 'found' && lookup.description
          ? { description: lookup.description }
          : {}),
        ...(highestSeverity === undefined ? {} : { highestSeverity }),
        ...(informational === undefined ? {} : { informational }),
        ...(ignoredNotice === undefined ? {} : { ignoredNotice }),
        ...(message === undefined ? {} : { lookupMessage: message }),
        ...(updateVersion === undefined ? {} : { updateVersion }),
        ...(yanked === undefined ? {} : { yanked }),
      };
    });
}

function buildInstall(
  project: ProjectSummary,
  reference: DependencyReference,
  lookup: CrateLookup | undefined,
  audits: ReadonlyMap<string, AuditResult>,
  includePrerelease: boolean,
  trusted: boolean,
): PackageInstall {
  const found = lookup?.status === 'found' ? lookup : undefined;
  const checks = vulnerabilitiesOf(project, reference, audits, trusted);
  const requirementBlocked = requirementBlockReason(reference);
  const rootUri =
    reference.kind === 'workspace'
      ? project.uri
      : reference.inherited
        ? project.workspace?.uri
        : undefined;
  const removeBlocked = removeBlockReason(reference);
  const base: PackageInstall = {
    ...checks,
    inherited: reference.inherited,
    key: reference.key,
    kind: reference.kind,
    optional: reference.optional,
    projectName: project.name,
    projectUri: project.uri,
    source: reference.source,
    yanked:
      reference.skippedReason === undefined &&
      reference.baseline !== undefined &&
      found?.releases.some(
        (release) => release.yanked && release.version === reference.baseline,
      ) === true,
    ...(reference.baseline === undefined ? {} : { baseline: reference.baseline }),
    ...(removeBlocked === undefined ? {} : { removeBlockedReason: removeBlocked }),
    ...(requirementBlocked === undefined ? {} : { requirementBlockedReason: requirementBlocked }),
    ...(rootUri !== undefined && requirementBlocked === undefined
      ? { workspaceEntry: { key: reference.key, rootUri } }
      : {}),
    ...(reference.note === undefined ? {} : { note: reference.note }),
    ...(reference.requirement === undefined ? {} : { requirement: reference.requirement }),
    ...(reference.target === undefined ? {} : { target: reference.target }),
    ...(reference.registry === undefined || reference.registry === 'crates-io'
      ? {}
      : { registry: reference.registry }),
  };
  const gap = updateGap(project, reference, lookup);

  if (gap) {
    return { ...base, updateGap: gap };
  }

  if (!found || reference.baseline === undefined || reference.source !== 'registry') {
    return base;
  }

  const update = findUpdate({
    baseline: reference.baseline,
    includePrerelease,
    releases: found.releases,
    ...(reference.requirement === undefined ? {} : { requirement: reference.requirement }),
    ...(project.rustVersion === undefined ? {} : { rustVersion: project.rustVersion }),
  });

  if (!update) {
    return base;
  }

  // The requirement of an inherited dependency is the workspace's, so changing it changes it for
  // every member that inherits it.
  const note = [
    update.note,
    update.route !== 'lock' && update.version && reference.inherited
      ? 'Declared in [workspace.dependencies]: the new requirement is written there, in the workspace root, for every member that inherits it.'
      : undefined,
  ]
    .filter((part): part is string => part !== undefined)
    .join(' ');

  return {
    ...base,
    ...(update.heldBack ? { heldBack: update.heldBack } : {}),
    ...(update.lockVersion ? { lockUpdateVersion: update.lockVersion } : {}),
    ...(note ? { updateNote: note } : {}),
    ...(update.route ? { updateRoute: update.route } : {}),
    ...(update.version ? { updateVersion: update.version } : {}),
  };
}

/**
 * What OSV found for the baseline, and why it could not be asked or fully read. Nothing yet is neither:
 * advisories are fetched after discovery, so an install without an answer is not asked about, and says
 * nothing. A skipped crate, a path or git crate and one with no baseline are named, never "safe".
 */
function vulnerabilitiesOf(
  project: ProjectSummary,
  reference: DependencyReference,
  audits: ReadonlyMap<string, AuditResult>,
  trusted: boolean,
): Pick<PackageInstall, 'informational' | 'vulnerabilities' | 'vulnerabilityGap'> {
  const none = { informational: [], vulnerabilities: [] };

  if (reference.kind === 'workspace') {
    return none;
  }

  if (reference.source !== 'registry') {
    return { ...none, vulnerabilityGap: LOCAL };
  }

  if (reference.skippedReason !== undefined) {
    return { ...none, vulnerabilityGap: reference.skippedReason };
  }

  if (reference.baseline === undefined) {
    return {
      ...none,
      vulnerabilityGap: reference.note ?? (project.lock.kind === 'none' ? NO_LOCK : NO_VERSION),
    };
  }

  const result = audits.get(auditKey(reference.name, reference.baseline));

  if (result === undefined && !trusted) {
    return { ...none, vulnerabilityGap: UNTRUSTED };
  }

  switch (result?.status) {
    case 'failed':
      return { ...none, vulnerabilityGap: `Advisories could not be fetched: ${result.message}` };
    case 'incomplete':
      return { ...none, vulnerabilityGap: INCOMPLETE };
    case 'checked': {
      const vulnerabilities = result.findings
        .filter((finding) => finding.informational === undefined)
        .map((finding): PackageVulnerability => ({
          aliases: finding.aliases,
          id: finding.id,
          severity: finding.severity,
          title: finding.title,
          ...(finding.url === undefined ? {} : { advisoryUrl: finding.url }),
          ...(finding.cve === undefined ? {} : { cve: finding.cve }),
        }));
      const informational = result.findings.flatMap((finding): InformationalAdvisory[] =>
        finding.informational === undefined
          ? []
          : [
              {
                id: finding.id,
                kind: finding.informational,
                title: finding.title,
                ...(finding.url === undefined ? {} : { url: finding.url }),
              },
            ],
      );

      return {
        informational,
        vulnerabilities,
        ...(result.unreadable.length > 0
          ? {
              vulnerabilityGap: `Could not read the affected versions of ${result.unreadable.join(', ')}, so ${result.unreadable.length === 1 ? 'it was' : 'they were'} not checked.`,
            }
          : {}),
      };
    }
    default:
      return none;
  }
}

/**
 * Moves each vulnerability an `audit.toml` ignores, by its id or any alias, out of the count and into
 * a list that is shown with the file that ignores it.
 */
function withIgnored(
  install: PackageInstall,
  ignored: ReadonlyMap<string, string> | undefined,
): PackageInstall {
  if (!ignored || ignored.size === 0 || install.vulnerabilities.length === 0) {
    return install;
  }

  const by = (vulnerability: PackageVulnerability): string | undefined =>
    [vulnerability.id, ...vulnerability.aliases]
      .map((id) => ignored.get(id))
      .find((file) => file !== undefined);
  const kept = install.vulnerabilities.filter((vulnerability) => by(vulnerability) === undefined);

  if (kept.length === install.vulnerabilities.length) {
    return install;
  }

  return {
    ...install,
    ignoredVulnerabilities: install.vulnerabilities.flatMap((vulnerability) => {
      const file = by(vulnerability);
      return file === undefined ? [] : [{ ...vulnerability, ignoredBy: file }];
    }),
    vulnerabilities: kept,
  };
}

function ignoredAdvisoriesNotice(installs: readonly PackageInstall[]): string | undefined {
  const entries = new Map<string, string>();

  for (const install of installs) {
    for (const advisory of install.ignoredVulnerabilities ?? []) {
      entries.set(
        advisory.id,
        `${advisory.id}${advisory.title ? ` (${advisory.title})` : ''} is ignored by ${advisory.ignoredBy}`,
      );
    }
  }

  return entries.size === 0
    ? undefined
    : `${[...entries.values()].sort().join('; ')}, so it is not counted as a vulnerability here.`;
}

/** The words that go with the deprecated mark for what RustSec calls unmaintained or unsound. */
function informationalNotice(installs: readonly PackageInstall[]): string | undefined {
  const entries = new Map<string, InformationalAdvisory>();

  for (const install of installs) {
    for (const advisory of install.informational) {
      entries.set(advisory.id, advisory);
    }
  }

  return entries.size === 0
    ? undefined
    : [...entries.values()]
        .sort((left, right) => left.id.localeCompare(right.id))
        .map(
          (advisory) =>
            `${advisory.kind.charAt(0).toUpperCase()}${advisory.kind.slice(1)}: ${advisory.title} (${advisory.id}).`,
        )
        .join(' ');
}

/**
 * Why nothing about this declaration could be looked up, or undefined when it can be (or has not been
 * answered yet). A declaration that is not a registry crate has nothing to look up, and a workspace
 * dependency's version is on the members that inherit it.
 */
function updateGap(
  project: ProjectSummary,
  reference: DependencyReference,
  lookup: CrateLookup | undefined,
): string | undefined {
  if (reference.source !== 'registry' || reference.kind === 'workspace') {
    return undefined;
  }

  if (reference.skippedReason !== undefined) {
    return reference.skippedReason;
  }

  if (reference.baseline === undefined) {
    return reference.note ?? (project.lock.kind === 'none' ? NO_LOCK : NO_VERSION);
  }

  switch (lookup?.status) {
    case 'failed':
    case 'skipped':
      return lookup.message;
    case 'notFound':
      return `${reference.name} was not found on crates.io.`;
    default:
      return undefined;
  }
}

/** The words that go with the deprecated mark: which yanked versions, and where. */
function yankedNotice(installs: readonly PackageInstall[]): string | undefined {
  const where = new Map<string, Set<string>>();

  for (const install of installs) {
    if (install.yanked && install.baseline) {
      where.set(
        install.baseline,
        (where.get(install.baseline) ?? new Set()).add(install.projectName),
      );
    }
  }

  if (where.size === 0) {
    return undefined;
  }

  const parts = [...where].map(([version, names]) => `${version} in ${[...names].join(', ')}`);

  return `Yanked: ${parts.join('; ')}. crates.io has withdrawn ${where.size === 1 ? 'this version' : 'these versions'}; the project still builds from its lock, but should move.`;
}
