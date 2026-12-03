import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { auditKey } from '../../../../src/family/extension/auditResults';
import { highestSeverity as severityOf } from '../../../../src/family/severity';
import type {
  DependencyReference,
  InstalledPackage,
  LookupStatus,
  PackageInstall,
  PackageVulnerability,
  ProjectSummary,
} from '../shared/model';
import { annotateInstalls, assessConsolidation } from './consolidation';
import { lookupKeyOf, packageId } from './projects';
import type { IndexVersion } from './pypi';
import { findUpdate } from './updates';
import { compareVersions } from './versions';

/**
 * What asking the index about a package found. A package an index may be asked about is looked up
 * in the background, and any when it is opened; one with no answer yet is `notAsked`, which says
 * nothing about it.
 */
export type PackageLookup =
  | {
      readonly description?: string;
      readonly status: 'found';
      /** The page listed more files than are read, so a version may be missing. */
      readonly truncated: boolean;
      /** Newest first. */
      readonly versions: readonly IndexVersion[];
    }
  | { readonly message: string; readonly status: 'failed' }
  | { readonly status: 'notFound' }
  | { readonly status: 'pending' }
  | { readonly message: string; readonly status: 'skipped' };

const NO_VERSION = 'No version is locked or pinned, so there is nothing to compare.';
const LOCAL =
  'It does not come from an index, so no index and no advisory database can be asked about it.';
const OTHER_INDEX =
  'It is asked of another index than PyPI alone, so its name is not sent to the advisory database.';
const UNTRUSTED = 'The workspace is not trusted, so no package is sent to the advisory database.';
const INCOMPLETE =
  'OSV has more advisories for this version than one answer holds, so it was not fully checked.';

/** What the list is built from besides the projects and what the index said. */
export interface ListOptions {
  /** What OSV found, by package and version. */
  readonly audits?: ReadonlyMap<string, AuditResult>;
  readonly includePrerelease?: boolean;
  /** OSV is asked only in a trusted workspace; an unasked package says so rather than nothing. */
  readonly trusted?: boolean;
}

/**
 * The Installed list: every declaration of every project, grouped by the package's normalised
 * name, so `Alpha_Pkg` in one file and `alpha-pkg` in another are one row. A yanked mark and an
 * update are given only to a baseline of a declaration the index was asked about, since a skipped
 * one may come from elsewhere, and a package that has not been answered yet has neither and no gap.
 */
export function buildInstalledPackages(
  projects: readonly ProjectSummary[],
  lookups: ReadonlyMap<string, PackageLookup>,
  options: ListOptions = {},
): InstalledPackage[] {
  const declarations = new Map<
    string,
    { project: ProjectSummary; reference: DependencyReference }[]
  >();

  for (const project of projects) {
    for (const reference of project.packages) {
      const id = packageId(reference.name);
      const list = declarations.get(id);

      if (list) {
        list.push({ project, reference });
      } else {
        declarations.set(id, [{ project, reference }]);
      }
    }
  }

  return [...declarations.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([id, entries]) => {
      const plain = entries.map(({ project, reference }) =>
        buildInstall(id, project, reference, lookups.get(lookupKeyOf(reference)), options),
      );
      const consolidation = assessConsolidation(plain);
      const installs = annotateInstalls(plain, consolidation, projects);
      // Local declarations have nothing to ask; the row is skipped when every one that could be
      // asked is.
      const asked = entries.filter(({ reference }) => reference.source === 'index');
      // The row speaks with the answer for the first declaration that is asked about.
      const speaker =
        asked.find(({ reference }) => reference.skippedReason === undefined) ?? entries[0];
      const lookup = speaker ? lookups.get(lookupKeyOf(speaker.reference)) : undefined;
      const skipped =
        asked.length > 0 && asked.every(({ reference }) => reference.skippedReason !== undefined);
      const status: LookupStatus = skipped ? 'skipped' : (lookup?.status ?? 'notAsked');
      const message = skipped
        ? asked[0]?.reference.skippedReason
        : lookup?.status === 'failed' || lookup?.status === 'skipped'
          ? lookup.message
          : lookup?.status === 'notFound'
            ? `${entries[0]?.reference.name ?? id} was not found ${speaker?.reference.route === undefined ? 'on PyPI' : 'on the indexes its project asks'}.`
            : undefined;
      const yanked = yankedNotice(installs, lookup);
      const highestSeverity = severityOf(installs.flatMap((install) => install.vulnerabilities));
      const updateVersion = installs
        .flatMap((install) => (install.updateVersion ? [install.updateVersion] : []))
        .sort((left, right) => compareVersions(right, left))[0];

      return {
        id,
        installs,
        lookup: status,
        name: entries[0]?.reference.name ?? id,
        ...(consolidation === undefined ? {} : { consolidation }),
        ...(lookup?.status === 'found' && lookup.description
          ? { description: lookup.description }
          : {}),
        ...(highestSeverity === undefined ? {} : { highestSeverity }),
        ...(message === undefined ? {} : { lookupMessage: message }),
        ...(updateVersion === undefined ? {} : { updateVersion }),
        ...(yanked === undefined ? {} : { yanked }),
      };
    });
}

function buildInstall(
  id: string,
  project: ProjectSummary,
  reference: DependencyReference,
  lookup: PackageLookup | undefined,
  options: ListOptions,
): PackageInstall {
  const found = lookup?.status === 'found' ? lookup : undefined;
  const base: PackageInstall = {
    ...vulnerabilitiesOf(id, reference, options),
    pinned: reference.pinned,
    projectName: project.name,
    projectUri: project.uri,
    section: reference.section,
    source: reference.source,
    syntax: reference.syntax,
    table: reference.table,
    yanked:
      reference.skippedReason === undefined &&
      reference.baseline !== undefined &&
      found?.versions.some((entry) => entry.yanked && entry.version === reference.baseline) ===
        true,
    ...(reference.baseline === undefined ? {} : { baseline: reference.baseline }),
    ...(reference.index === undefined ? {} : { index: reference.index }),
    ...(reference.line === undefined ? {} : { line: reference.line }),
    ...(reference.note === undefined ? {} : { note: reference.note }),
    ...(reference.removeBlockedReason === undefined
      ? {}
      : { removeBlockedReason: reference.removeBlockedReason }),
    ...(reference.requirement === undefined ? {} : { requirement: reference.requirement }),
    ...(reference.requirementBlockedReason === undefined
      ? {}
      : { requirementBlockedReason: reference.requirementBlockedReason }),
  };
  const gap = updateGap(reference, lookup);

  if (gap) {
    return { ...base, updateGap: gap };
  }

  if (!found || reference.baseline === undefined || reference.source !== 'index') {
    return base;
  }

  const update = findUpdate({
    baseline: reference.baseline,
    pinned: reference.pinned,
    releases: found.versions,
    ...(options.includePrerelease === undefined
      ? {}
      : { includePrerelease: options.includePrerelease }),
    ...(reference.requirement === undefined
      ? {}
      : { requirement: { syntax: reference.syntax, text: reference.requirement } }),
    ...(project.requiresPython === undefined
      ? {}
      : {
          requiresPython: {
            // A Poetry project that has no `[project]` table writes it in Poetry's own syntax.
            syntax: project.requiresPythonSyntax ?? 'pep440',
            text: project.requiresPython,
          },
        }),
    ...(project.tool === undefined ? {} : { tool: project.tool }),
  });

  if (!update) {
    return base;
  }

  const truncated =
    found.truncated && update.version
      ? 'The index lists more files than are read, so a newer version may exist.'
      : undefined;
  const note = [update.note, truncated].filter((part) => part !== undefined).join(' ');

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
 * What OSV found for the baseline, and why it could not be asked or fully read. A skipped package, a
 * local one and one with no baseline are named, never "safe"; one that simply has no answer yet says
 * nothing, unless the workspace is not trusted, when none will come.
 */
function vulnerabilitiesOf(
  id: string,
  reference: DependencyReference,
  options: ListOptions,
): Pick<PackageInstall, 'vulnerabilities' | 'vulnerabilityGap'> {
  const none = { vulnerabilities: [] };

  if (reference.source !== 'index') {
    return { ...none, vulnerabilityGap: LOCAL };
  }

  if (reference.skippedReason !== undefined) {
    return { ...none, vulnerabilityGap: reference.skippedReason };
  }

  if (reference.route !== undefined) {
    return { ...none, vulnerabilityGap: OTHER_INDEX };
  }

  if (reference.baseline === undefined) {
    return { ...none, vulnerabilityGap: NO_VERSION };
  }

  const result = options.audits?.get(auditKey(id, reference.baseline));

  switch (result?.status) {
    case 'failed':
      return { ...none, vulnerabilityGap: `Advisories could not be fetched: ${result.message}` };
    case 'incomplete':
      return { ...none, vulnerabilityGap: INCOMPLETE };
    case 'checked':
      return {
        vulnerabilities: result.findings.map((finding): PackageVulnerability => ({
          aliases: finding.aliases,
          id: finding.id,
          severity: finding.severity,
          title: finding.title,
          ...(finding.url === undefined ? {} : { advisoryUrl: finding.url }),
          ...(finding.cve === undefined ? {} : { cve: finding.cve }),
        })),
        ...(result.unreadable.length > 0
          ? {
              vulnerabilityGap: `Could not read the affected versions of ${result.unreadable.join(', ')}, so ${result.unreadable.length === 1 ? 'it was' : 'they were'} not checked.`,
            }
          : {}),
      };
    default:
      return options.trusted === false ? { ...none, vulnerabilityGap: UNTRUSTED } : none;
  }
}

/**
 * Why nothing about this declaration could be looked up, or undefined when it can be (or has not
 * been answered yet). A declaration that is local has nothing to look up.
 */
function updateGap(
  reference: DependencyReference,
  lookup: PackageLookup | undefined,
): string | undefined {
  if (reference.source !== 'index') {
    return undefined;
  }

  if (reference.skippedReason !== undefined) {
    return reference.skippedReason;
  }

  if (reference.baseline === undefined) {
    return NO_VERSION;
  }

  switch (lookup?.status) {
    case 'failed':
    case 'skipped':
      return lookup.message;
    case 'notFound':
      return `${reference.name} was not found ${reference.route === undefined ? 'on PyPI' : 'on the indexes its project asks'}.`;
    default:
      return undefined;
  }
}

/** The words that go with the deprecated mark: which yanked versions, where, and the index's reason. */
function yankedNotice(
  installs: readonly PackageInstall[],
  lookup: PackageLookup | undefined,
): string | undefined {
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

  const reasonOf = (version: string): string | undefined =>
    lookup?.status === 'found'
      ? lookup.versions.find((entry) => entry.version === version)?.yankedReason
      : undefined;
  const parts = [...where].map(([version, names]) => {
    const reason = reasonOf(version);

    return `${version} in ${[...names].join(', ')}${reason ? ` (${reason})` : ''}`;
  });

  return `Yanked: ${parts.join('; ')}. The index has withdrawn ${where.size === 1 ? 'this version' : 'these versions'}; a lock or a pin still installs it, but the project should move.`;
}
