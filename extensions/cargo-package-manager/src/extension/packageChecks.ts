import { auditInBatches } from '../../../../src/family/extension/auditRun';
import type { AuditRun } from '../../../../src/family/extension/auditRun';
import { isAbortError } from '../../../../src/family/extension/concurrency';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import type { ProjectSummary } from '../shared/model';
import { assess } from './advisories';
import { auditKey } from '../../../../src/family/extension/auditResults';
import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { NotFoundError } from './cratesIo';
import { lookupKey } from './lookupKey';
import type { IndexVersion } from './cratesIo';
import type { CrateLookup } from './installedPackages';
import type { OsvQuery } from './osv';
import type { Release } from './updates';
import { compareVersions } from './versions';

/**
 * The most crates asked about in the background at once. A repository chooses its dependencies, and
 * each crate is a request to crates.io, so a manifest that names a hundred thousand must not become a
 * hundred thousand requests. The rest are named as not looked up, never as missing.
 */
export const MAX_LOOKUPS = 1000;

/**
 * The registry crates that crates.io and OSV can be asked about, each with the versions its projects
 * lock: what has a locked version, is not a path, git or workspace entry, and was not skipped. Nothing
 * else is sent to either, so a private registry's crate names stay out of both.
 */
function locked(
  projects: readonly ProjectSummary[],
  scope: 'audits' | 'lookups',
): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();

  for (const project of projects) {
    for (const reference of project.packages) {
      if (
        reference.source === 'registry' &&
        reference.kind !== 'workspace' &&
        reference.skippedReason === undefined &&
        reference.baseline !== undefined &&
        // Another registry's crates are asked of that registry. OSV is only ever asked about
        // crates.io's (including through a mirror that replaces it), so a private registry's names
        // never leave for a third party.
        (scope === 'lookups' ||
          reference.registry === undefined ||
          reference.registry === 'crates-io')
      ) {
        const key =
          scope === 'lookups' ? lookupKey(reference.name, reference.registryId) : reference.name;
        const versions = found.get(key);

        if (versions) {
          versions.add(reference.baseline);
        } else {
          found.set(key, new Set([reference.baseline]));
        }
      }
    }
  }

  return found;
}

function declaredKeys(projects: readonly ProjectSummary[]): Set<string> {
  return new Set(
    projects.flatMap((project) =>
      project.packages.map((entry) => lookupKey(entry.name, entry.registryId)),
    ),
  );
}

/** Forgets what was learnt about crates no project declares any more. */
export function pruneLookups(
  projects: readonly ProjectSummary[],
  lookups: Map<string, CrateLookup>,
): void {
  const keys = declaredKeys(projects);

  for (const key of lookups.keys()) {
    if (!keys.has(key)) {
      lookups.delete(key);
    }
  }
}

/**
 * The crates to ask about: each registry crate with a locked version in some project, which is all
 * an update can be found for. What was found is kept; anything else is asked again, because a crate
 * may since have been published and a failed request may since have recovered. Those beyond
 * `MAX_LOOKUPS` are recorded, without the network, as not looked up.
 */
export function planLookups(
  projects: readonly ProjectSummary[],
  lookups: Map<string, CrateLookup>,
): string[] {
  const pending = [...locked(projects, 'lookups').keys()]
    .sort()
    .filter((name) => lookups.get(name)?.status !== 'found');

  for (const name of pending.slice(MAX_LOOKUPS)) {
    lookups.set(name, {
      message: `Only the first ${String(MAX_LOOKUPS)} crates are looked up in the background, so this one was not.`,
      status: 'skipped',
    });
  }

  return pending.slice(0, MAX_LOOKUPS);
}

/** Everything a round of lookups reads and writes, so it can run without VS Code. */
export interface CheckRun {
  /** False once a newer refresh has superseded this one, after which nothing is recorded. */
  readonly isCurrent: () => boolean;
  readonly lookups: Map<string, CrateLookup>;
  /** Called after each result is recorded, so the view can show it. */
  readonly onProgress: () => void;
  readonly signal: AbortSignal;
  readonly versions: (name: string, signal: AbortSignal) => Promise<readonly IndexVersion[]>;
}

/** What an update is decided by: no dependencies, features or checksums are kept. */
export function releasesOf(versions: readonly IndexVersion[]): Release[] {
  return versions.map((entry) => ({
    version: entry.version,
    yanked: entry.yanked,
    ...(entry.rustVersion ? { rustVersion: entry.rustVersion } : {}),
  }));
}

/**
 * Asks crates.io about each crate and records the answer. Rejects with an abort error when the
 * signal aborts. Every other failure is recorded against the crate it was about, so none is ever
 * reported as missing, or as up to date, because a request went wrong.
 */
export async function checkCrates(run: CheckRun, names: readonly string[]): Promise<void> {
  if (run.isCurrent()) {
    for (const name of names) {
      if (run.lookups.get(name)?.status !== 'found') {
        run.lookups.set(name, { status: 'pending' });
      }
    }

    run.onProgress();
  }

  await Promise.all(
    names.map(async (name) => {
      const lookup = await lookUp(run, name);

      if (run.isCurrent() && lookup) {
        run.lookups.set(name, lookup);
        run.onProgress();
      }
    }),
  );

  run.signal.throwIfAborted();
}

async function lookUp(run: CheckRun, name: string): Promise<CrateLookup | undefined> {
  try {
    const releases = releasesOf(await run.versions(name, run.signal));
    const kept = run.lookups.get(name);

    return {
      releases,
      status: 'found',
      ...(kept?.status === 'found' && kept.description ? { description: kept.description } : {}),
    };
  } catch (error) {
    if (isAbortError(error)) {
      // Cut short, not answered: leave no lookup that reads as still pending.
      if (run.lookups.get(name)?.status === 'pending') {
        run.lookups.delete(name);
      }

      return undefined;
    }

    return error instanceof NotFoundError
      ? { status: 'notFound' }
      : { message: toErrorMessage(error), status: 'failed' };
  }
}

/**
 * The questions to put to OSV: each locked crate and version, for at most `MAX_LOOKUPS` crates, but
 * what was already checked is kept and not asked again. A failed or incomplete answer is asked again.
 * None until the workspace is trusted: OSV is a third party, not the registry, and the family's
 * before-trust rule (point 6) asks it only once trusted.
 */
export function planAudits(
  projects: readonly ProjectSummary[],
  audits: ReadonlyMap<string, AuditResult>,
  trusted: boolean,
): OsvQuery[] {
  if (!trusted) {
    return [];
  }

  const crates = [...locked(projects, 'audits').entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  );

  return crates.slice(0, MAX_LOOKUPS).flatMap(([name, versions]) =>
    [...versions]
      .sort((left, right) => compareVersions(left, right))
      .filter((version) => audits.get(auditKey(name, version))?.status !== 'checked')
      .map((version) => ({ name, version })),
  );
}

export type { AuditRun } from '../../../../src/family/extension/auditRun';

/**
 * Asks OSV about each crate and version, a batch at a time, by the family's `auditInBatches`, with
 * this ecosystem's own check of a record against a version. Rejects with an abort error when the
 * signal aborts.
 */
export function auditCrates(run: AuditRun, queries: readonly OsvQuery[]): Promise<void> {
  return auditInBatches(run, queries, assess);
}
