import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { auditInBatches } from '../../../../src/family/extension/auditRun';
import type { AuditRun } from '../../../../src/family/extension/auditRun';
import { auditKey } from '../../../../src/family/extension/auditResults';
import { isAbortError } from '../../../../src/family/extension/concurrency';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import type { ProjectSummary } from '../shared/model';
import { assess } from './advisories';
import type { PackageLookup } from './installedPackages';
import type { OsvQuery } from './osv';
import { lookupKeyOf, packageId } from './projects';
import type { IndexListing } from './pypi';
import { NotFoundError } from './pypi';
import { compareVersions } from './versions';

/**
 * The most packages asked about in the background at once. A repository chooses its dependencies,
 * and each package is a request to an index, so a file that names a hundred thousand must not become
 * a hundred thousand requests. The rest are named as not looked up, never as missing.
 */
export const MAX_LOOKUPS = 1000;

/**
 * The packages an index can be asked about, each with the baselines its projects have: what comes
 * from an index and was not skipped. Nothing else is sent anywhere, so a name that a lock, a file or
 * the user's own configuration places on another index stays out of every request.
 */
function askable(
  projects: readonly ProjectSummary[],
  /** Only what is asked of PyPI alone, by its name: what a third party may be told. */
  pypiOnly = false,
): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();

  for (const project of projects) {
    for (const reference of project.packages) {
      if (
        reference.source === 'index' &&
        reference.skippedReason === undefined &&
        !(pypiOnly && reference.route !== undefined)
      ) {
        const id = pypiOnly ? packageId(reference.name) : lookupKeyOf(reference);
        const versions = found.get(id) ?? new Set<string>();

        if (reference.baseline !== undefined) {
          versions.add(reference.baseline);
        }

        found.set(id, versions);
      }
    }
  }

  return found;
}

/** Forgets what was learnt about packages no project declares any more. */
export function pruneLookups(
  projects: readonly ProjectSummary[],
  lookups: Map<string, PackageLookup>,
): void {
  const declared = new Set(
    projects.flatMap((project) => project.packages.map((entry) => lookupKeyOf(entry))),
  );

  for (const id of lookups.keys()) {
    if (!declared.has(id)) {
      lookups.delete(id);
    }
  }
}

/**
 * The packages to ask about: each one a project declares that an index may be asked for. What was
 * found is kept; anything else is asked again, because a package may since have been published and
 * a failed request may since have recovered. Those beyond `MAX_LOOKUPS` are recorded, without the
 * network, as not looked up.
 */
export function planLookups(
  projects: readonly ProjectSummary[],
  lookups: Map<string, PackageLookup>,
): string[] {
  const pending = [...askable(projects).keys()]
    .sort()
    .filter((id) => lookups.get(id)?.status !== 'found');

  for (const id of pending.slice(MAX_LOOKUPS)) {
    lookups.set(id, {
      message: `Only the first ${String(MAX_LOOKUPS)} packages are looked up in the background, so this one was not.`,
      status: 'skipped',
    });
  }

  return pending.slice(0, MAX_LOOKUPS);
}

/** Everything a round of lookups reads and writes, so it can run without VS Code. */
export interface CheckRun {
  /** False once a newer refresh has superseded this one, after which nothing is recorded. */
  readonly isCurrent: () => boolean;
  readonly lookups: Map<string, PackageLookup>;
  /** Called after each result is recorded, so the view can show it. */
  readonly onProgress: () => void;
  readonly signal: AbortSignal;
  readonly versions: (id: string, signal: AbortSignal) => Promise<IndexListing>;
}

/**
 * Asks the index about each package and records the answer. Rejects with an abort error when the
 * signal aborts. Every other failure is recorded against the package it was about, so none is ever
 * reported as missing, or as up to date, because a request went wrong.
 */
export async function checkPackages(run: CheckRun, ids: readonly string[]): Promise<void> {
  if (run.isCurrent()) {
    for (const id of ids) {
      if (run.lookups.get(id)?.status !== 'found') {
        run.lookups.set(id, { status: 'pending' });
      }
    }

    run.onProgress();
  }

  await Promise.all(
    ids.map(async (id) => {
      const lookup = await lookUp(run, id);

      if (run.isCurrent() && lookup) {
        run.lookups.set(id, lookup);
        run.onProgress();
      }
    }),
  );

  run.signal.throwIfAborted();
}

async function lookUp(run: CheckRun, id: string): Promise<PackageLookup | undefined> {
  try {
    const listing = await run.versions(id, run.signal);
    const kept = run.lookups.get(id);

    return {
      status: 'found',
      truncated: listing.truncated,
      versions: listing.versions,
      ...(kept?.status === 'found' && kept.description ? { description: kept.description } : {}),
    };
  } catch (error) {
    if (isAbortError(error)) {
      // Cut short, not answered: leave no lookup that reads as still pending.
      if (run.lookups.get(id)?.status === 'pending') {
        run.lookups.delete(id);
      }

      return undefined;
    }

    return error instanceof NotFoundError
      ? { status: 'notFound' }
      : { message: toErrorMessage(error), status: 'failed' };
  }
}

/**
 * The questions to put to OSV: each askable package and each baseline of it, for at most
 * `MAX_LOOKUPS` packages; what was already checked is kept and not asked again, and a failed or
 * incomplete answer is asked again. Only what PyPI itself may be asked about is here, so a name kept
 * on another index never leaves for a third party.
 */
export function planAudits(
  projects: readonly ProjectSummary[],
  audits: ReadonlyMap<string, AuditResult>,
): OsvQuery[] {
  const packages = [...askable(projects, true).entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  );

  return packages.slice(0, MAX_LOOKUPS).flatMap(([name, versions]) =>
    [...versions]
      .sort((left, right) => compareVersions(left, right))
      .filter((version) => audits.get(auditKey(name, version))?.status !== 'checked')
      .map((version) => ({ name, version })),
  );
}

export type { AuditRun } from '../../../../src/family/extension/auditRun';

/**
 * Asks OSV about each package and version, a batch at a time, by the family's `auditInBatches`,
 * with this ecosystem's own check of a record against a version. Rejects with an abort error when
 * the signal aborts.
 */
export function auditPackages(run: AuditRun, queries: readonly OsvQuery[]): Promise<void> {
  return auditInBatches(run, queries, assess);
}
