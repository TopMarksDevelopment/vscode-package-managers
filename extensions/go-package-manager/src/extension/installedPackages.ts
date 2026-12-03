import { highestSeverity } from '../../../../src/family/severity';
import type {
  DependencyReference,
  InstalledPackage,
  LookupStatus,
  PackageInstall,
  PackageVulnerability,
  ProjectSummary,
} from '../shared/model';
import type { Finding } from './advisories';
import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { auditKey } from '../../../../src/family/extension/auditResults';
import { installBlockReason, removeBlockReason } from './changeGuards';
import { annotateInstalls, assessConsolidation } from './consolidation';
import { compareGoVersions, isValidGoVersion } from './goVersions';
import type { Retraction } from './updates';
import { findPinnedUpdate, findUpdate, isRetracted } from './updates';
import { compareVersions } from './versions';

/**
 * What asking the proxy about a module found: its versions, what its newest `go.mod` retracts and
 * says of it, and the `go` line of the versions whose `go.mod` was read. A module that was not asked
 * about has none, which is `notAsked` and says nothing about it.
 */
export type ModuleLookup =
  | {
      readonly deprecated?: string;
      /** The `go` line of each version whose `go.mod` was read. */
      readonly goLines: ReadonlyMap<string, string>;
      readonly retractions: readonly Retraction[];
      readonly status: 'found';
      /**
       * When each of the versions an update may move to was made (an ISO time, from the proxy's
       * `.info`), for a module some project pins to a commit: that is what a commit is compared with.
       * Absent when no time was asked for, which is every module not pinned; present, and without a
       * version, when its time could not be read.
       */
      readonly times?: ReadonlyMap<string, string>;
      /** Newest first, without pseudo-versions. */
      readonly versions: readonly string[];
    }
  | { readonly message: string; readonly status: 'failed' | 'skipped' }
  | { readonly status: 'notFound' }
  | { readonly status: 'pending' };

const REPLACED_GAP =
  'It is replaced in go.mod, so what is built is not this version, and nothing is compared.';
const PSEUDO_VULNERABILITY_GAP =
  'The version is a pseudo-version, a commit. An advisory names the releases that fix it, which a commit cannot be compared with, so it is not checked.';
const INCOMPATIBLE_GAP =
  'A +incompatible version is not matched against a record of advisories, so it is not checked.';

/**
 * The Installed list: every requirement of every project, grouped by module path, with what the
 * lookups and the advisory check found for each. A module that could not be looked up or checked says
 * why on the install and is never read as up to date or as having no vulnerabilities.
 */
export function buildInstalledPackages(
  projects: readonly ProjectSummary[],
  lookups: ReadonlyMap<string, ModuleLookup>,
  audits: ReadonlyMap<string, AuditResult> = new Map(),
  includePrerelease = false,
  trusted = true,
  installedGo?: string,
): InstalledPackage[] {
  const declarations = new Map<
    string,
    { project: ProjectSummary; reference: DependencyReference }[]
  >();

  for (const project of projects) {
    for (const reference of project.packages) {
      const list = declarations.get(reference.path);

      if (list) {
        list.push({ project, reference });
      } else {
        declarations.set(reference.path, [{ project, reference }]);
      }
    }
  }

  return [...declarations.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([id, entries]) => {
      const lookup = lookups.get(id);
      const listed = entries.map(({ project, reference }) =>
        installOf(id, project, reference, lookup, audits, includePrerelease, trusted, installedGo),
      );
      const consolidation = assessConsolidation(listed);
      const installs = annotateInstalls(listed, consolidation);
      const status: LookupStatus = lookup?.status ?? 'notAsked';
      const vulnerabilities = installs.flatMap((install) => install.vulnerabilities);
      const severity = highestSeverity(vulnerabilities);
      const retracted = retractedNotice(installs);
      const updateVersion = installs
        .flatMap((install) => (install.updateVersion ? [install.updateVersion] : []))
        .sort((left, right) => compareVersions(right, left))[0];

      return {
        id,
        installs,
        ...(consolidation === undefined ? {} : { consolidation }),
        lookup: status,
        ...(lookup?.status === 'found' && lookup.deprecated
          ? { deprecated: lookup.deprecated }
          : {}),
        ...(lookup?.status === 'failed' || lookup?.status === 'skipped'
          ? { lookupMessage: lookup.message }
          : {}),
        ...(lookup?.status === 'notFound'
          ? { lookupMessage: `${id} was not found in the module proxy.` }
          : {}),
        ...(severity === undefined ? {} : { highestSeverity: severity }),
        ...(retracted === undefined ? {} : { retracted }),
        ...(updateVersion === undefined ? {} : { updateVersion }),
      };
    });
}

function installOf(
  id: string,
  project: ProjectSummary,
  reference: DependencyReference,
  lookup: ModuleLookup | undefined,
  audits: ReadonlyMap<string, AuditResult>,
  includePrerelease: boolean,
  trusted: boolean,
  installedGo: string | undefined,
): PackageInstall {
  const found = lookup?.status === 'found' ? lookup : undefined;
  const retracted = found !== undefined && isRetracted(reference.baseline, found.retractions);
  const query =
    found && reference.replaced === undefined
      ? {
          baseline: reference.baseline,
          goLines: found.goLines,
          includePrerelease,
          retractions: found.retractions,
          versions: found.versions,
          ...(reference.excluded ? { excluded: new Set(reference.excluded) } : {}),
          ...(project.goVersion === undefined ? {} : { projectGo: project.goVersion }),
          ...(found.times === undefined ? {} : { releaseTimes: found.times }),
        }
      : undefined;
  // A commit is compared by its time, as Go compares it; a release by its version.
  const pinned = query && reference.pseudo ? findPinnedUpdate(query) : undefined;
  const update =
    pinned === undefined
      ? query && !reference.pseudo
        ? findUpdate(query)
        : undefined
      : pinned.kind === 'update'
        ? pinned.update
        : undefined;
  const audit = audits.get(auditKey(id, reference.baseline));
  const updateGap = pinned?.kind === 'unknown' ? pinned.reason : updateGapOf(reference, lookup);
  const checked = audit?.status === 'checked' ? audit : undefined;
  const vulnerabilityGap = vulnerabilityGapOf(reference, lookup, audit, trusted);
  const changeBlocked = installBlockReason(project, reference);
  const removeBlocked = removeBlockReason(project, reference);
  const updateBlocked = tooNewForGo(update?.needsGo, installedGo);

  return {
    baseline: reference.baseline,
    checksum: reference.checksum,
    line: reference.line,
    projectName: project.name,
    projectUri: project.uri,
    pseudo: reference.pseudo,
    retracted,
    vulnerabilities: checked ? checked.findings.map(vulnerabilityOf) : [],
    ...(changeBlocked === undefined ? {} : { changeBlockedReason: changeBlocked }),
    ...(reference.excluded ? { excluded: reference.excluded } : {}),
    ...(reference.note === undefined ? {} : { note: reference.note }),
    ...(removeBlocked === undefined ? {} : { removeBlockedReason: removeBlocked }),
    ...(reference.replaced === undefined ? {} : { replaced: reference.replaced }),
    ...(updateBlocked === undefined ? {} : { updateBlockedReason: updateBlocked }),
    ...(update?.note === undefined ? {} : { updateNote: update.note }),
    ...(update === undefined ? {} : { updateVersion: update.version }),
    ...(update !== undefined || updateGap === undefined ? {} : { updateGap }),
    ...(vulnerabilityGap === undefined ? {} : { vulnerabilityGap }),
  };
}

/**
 * Why an update cannot be taken with the Go found: its `go.mod` asks for a newer Go, and every
 * command runs with `GOTOOLCHAIN=local`, so Go would refuse it and write nothing (seen: "requires go
 * >= 1.99 (running go 1.24.7; GOTOOLCHAIN=local)"). Nothing is said until the Go is known.
 */
function tooNewForGo(needs: string | undefined, installed: string | undefined): string | undefined {
  return needs !== undefined &&
    installed !== undefined &&
    isValidGoVersion(installed) &&
    compareGoVersions(needs, installed) > 0
    ? `It needs Go ${needs}, and the Go found is ${installed}. Every command runs with GOTOOLCHAIN=local, so Go would refuse it.`
    : undefined;
}

/** Why an update could not be looked for, when it could not: said, never read as up to date. */
function updateGapOf(
  reference: DependencyReference,
  lookup: ModuleLookup | undefined,
): string | undefined {
  if (reference.replaced !== undefined) {
    return REPLACED_GAP;
  }

  return lookup?.status === 'failed' || lookup?.status === 'skipped'
    ? lookup.message
    : lookup?.status === 'notFound'
      ? 'The module proxy does not have this module.'
      : undefined;
}

function vulnerabilityGapOf(
  reference: DependencyReference,
  lookup: ModuleLookup | undefined,
  audit: AuditResult | undefined,
  trusted: boolean,
): string | undefined {
  if (reference.replaced !== undefined) {
    return REPLACED_GAP;
  }

  if (reference.pseudo) {
    return PSEUDO_VULNERABILITY_GAP;
  }

  if (reference.baseline.includes('+incompatible')) {
    return INCOMPATIBLE_GAP;
  }

  if (lookup?.status === 'skipped') {
    return `${lookup.message} Nothing about it is sent to the advisory database either.`;
  }

  if (audit === undefined && !trusted) {
    return 'The workspace is not trusted, so no module is sent to the advisory database.';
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

/** The words that go with the deprecated mark: which retracted versions, and where. */
function retractedNotice(installs: readonly PackageInstall[]): string | undefined {
  const where = new Map<string, Set<string>>();

  for (const install of installs) {
    if (install.retracted) {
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

  return `Retracted: ${parts.join('; ')}. The module's author has withdrawn ${where.size === 1 ? 'this version' : 'these versions'}; the project still builds from it, and Go warns when one is chosen.`;
}
