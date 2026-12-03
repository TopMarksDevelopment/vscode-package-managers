import { auditInBatches } from '../../../../src/family/extension/auditRun';
import type { AuditRun } from '../../../../src/family/extension/auditRun';
import { isAbortError } from '../../../../src/family/extension/concurrency';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import type { ProjectSummary } from '../shared/model';
import { isValidLookupPath } from '../shared/names';
import { assess } from './advisories';
import { auditKey } from '../../../../src/family/extension/auditResults';
import type { AuditResult } from '../../../../src/family/extension/auditResults';
import type { GoMod } from './goMod';
import type { ModuleLookup } from './installedPackages';
import type { OsvQuery } from './osv';
import type { ModuleListing } from './moduleProxy';
import { NotFoundError, SkippedError } from './moduleProxy';
import { isRetracted } from './updates';
import { compareVersions, isIncompatible, isPrerelease } from './versions';

/**
 * The most modules asked about in the background at once. A repository chooses its requirements, and
 * each module is several requests to the user's proxy, so a go.mod that names a hundred thousand must
 * not become hundreds of thousands of requests. The rest are named as not looked up, never as missing.
 */
export const MAX_LOOKUPS = 1000;

const WORKERS = 10;

/**
 * The modules a proxy and the advisory database can be asked about, each with the versions its
 * projects record. A module that is replaced and a path no proxy could serve are left out: what is
 * built is not that version, or there is nothing to ask. A pseudo-version is asked of the proxy,
 * since a release may have followed the commit, but not of the advisory database, whose records name
 * releases. For the advisory database a `+incompatible` version is left out too, and a private
 * module is left to `isPrivate`, so that its path goes to no third party.
 */
function askable(
  projects: readonly ProjectSummary[],
  scope: 'audits' | 'lookups',
  isPrivate: (path: string) => boolean,
): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();

  for (const project of projects) {
    for (const reference of project.packages) {
      if (
        reference.replaced === undefined &&
        (scope === 'lookups' || !reference.pseudo) &&
        isValidLookupPath(reference.path) &&
        (scope === 'lookups' || (!isIncompatible(reference.baseline) && !isPrivate(reference.path)))
      ) {
        const versions = found.get(reference.path);

        if (versions) {
          versions.add(reference.baseline);
        } else {
          found.set(reference.path, new Set([reference.baseline]));
        }
      }
    }
  }

  return found;
}

/**
 * The modules some project pins to a commit (a pseudo-version) and does not replace. Only for these
 * is a release's time asked of the proxy: it is what the commit is compared with.
 */
export function pinnedModules(projects: readonly ProjectSummary[]): Set<string> {
  return new Set(
    projects.flatMap((project) =>
      project.packages
        .filter((reference) => reference.pseudo && reference.replaced === undefined)
        .map((reference) => reference.path),
    ),
  );
}

/** Forgets what was learnt about modules no project requires any more. */
export function pruneLookups(
  projects: readonly ProjectSummary[],
  lookups: Map<string, ModuleLookup>,
): void {
  const paths = new Set(projects.flatMap((project) => project.packages.map((entry) => entry.path)));

  for (const path of lookups.keys()) {
    if (!paths.has(path)) {
      lookups.delete(path);
    }
  }
}

/**
 * The modules to ask about: each with a release some project records. What was found is kept;
 * anything else is asked again, because a module may since have been published and a failed request
 * may since have recovered. Those beyond `MAX_LOOKUPS` are recorded, without the network, as not
 * looked up.
 */
export function planLookups(
  projects: readonly ProjectSummary[],
  lookups: Map<string, ModuleLookup>,
): string[] {
  const pinned = pinnedModules(projects);
  const pending = [...askable(projects, 'lookups', () => false).keys()].sort().filter((path) => {
    const known = lookups.get(path);

    // Found before a project pinned it: what was kept has no times, and is asked again for them.
    return known?.status !== 'found' || (pinned.has(path) && known.times === undefined);
  });

  for (const path of pending.slice(MAX_LOOKUPS)) {
    lookups.set(path, {
      message: `Only the first ${String(MAX_LOOKUPS)} modules are looked up in the background, so this one was not.`,
      status: 'skipped',
    });
  }

  return pending.slice(0, MAX_LOOKUPS);
}

/** Everything a round of lookups reads and writes, so it can run without VS Code. */
export interface CheckRun {
  /** False once a newer refresh has superseded this one, after which nothing is recorded. */
  readonly isCurrent: () => boolean;
  readonly lookups: Map<string, ModuleLookup>;
  readonly moduleFile: (path: string, version: string, signal: AbortSignal) => Promise<GoMod>;
  /** Called after each result is recorded, so the view can show it. */
  readonly onProgress: () => void;
  /** The modules some project pins to a commit, whose releases' times are read; none if left out. */
  readonly pinned?: ReadonlySet<string>;
  /** When a release was made, from the proxy's `.info` (an ISO time). */
  readonly releaseTime?: (path: string, version: string, signal: AbortSignal) => Promise<string>;
  readonly signal: AbortSignal;
  readonly versions: (path: string, signal: AbortSignal) => Promise<ModuleListing>;
}

/**
 * Asks the proxy about each module and records the answer. Rejects with an abort error when the
 * signal aborts. Every other failure is recorded against the module it was about, so none is ever
 * reported as missing, or as up to date, because a request went wrong.
 */
export async function checkModules(run: CheckRun, paths: readonly string[]): Promise<void> {
  if (run.isCurrent()) {
    for (const path of paths) {
      if (run.lookups.get(path)?.status !== 'found') {
        run.lookups.set(path, { status: 'pending' });
      }
    }

    run.onProgress();
  }

  const queue = [...paths];

  await Promise.all(
    Array.from({ length: Math.min(WORKERS, queue.length) }, async () => {
      for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
        const lookup = await lookUp(run, path);

        if (run.isCurrent() && lookup) {
          run.lookups.set(path, lookup);
          run.onProgress();
        }
      }
    }),
  );

  run.signal.throwIfAborted();
}

async function lookUp(run: CheckRun, path: string): Promise<ModuleLookup | undefined> {
  try {
    const listing = await run.versions(path, run.signal);

    const { releaseTime } = run;

    return await foundLookup(
      listing,
      (version) => run.moduleFile(path, version, run.signal),
      run.signal,
      run.pinned?.has(path) && releaseTime
        ? (version) => releaseTime(path, version, run.signal)
        : undefined,
    );
  } catch (error) {
    if (isAbortError(error)) {
      // Cut short, not answered: leave no lookup that reads as still pending.
      if (run.lookups.get(path)?.status === 'pending') {
        run.lookups.delete(path);
      }

      return undefined;
    }

    return error instanceof NotFoundError
      ? { status: 'notFound' }
      : error instanceof SkippedError
        ? { message: toErrorMessage(error), status: 'skipped' }
        : { message: toErrorMessage(error), status: 'failed' };
  }
}

/**
 * What a listing and a few `go.mod` files say of a module: the newest version's file is where Go
 * reads retractions and a deprecation from, and the files of the versions an update may move to say
 * what `go` line they need. A file that cannot be read leaves that fact out, not the module. When
 * `releaseTime` is given, the module is one some project pins to a commit, and the time of those same
 * versions is read too, which is one request each and is asked of no other module.
 */
export async function foundLookup(
  listing: ModuleListing,
  moduleFile: (version: string) => Promise<GoMod>,
  signal?: AbortSignal,
  releaseTime?: (version: string) => Promise<string>,
): Promise<ModuleLookup> {
  const newest = listing.versions[0];
  const goLines = new Map<string, string>();
  const soft = async (version: string): Promise<GoMod | undefined> => {
    try {
      return await moduleFile(version);
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) {
        throw error;
      }

      return undefined;
    }
  };
  const newestMod = newest ? await soft(newest) : undefined;
  const retractions = (newestMod?.retracts ?? []).map((range) => ({
    high: range.high,
    low: range.low,
  }));

  if (newest && newestMod?.goVersion) {
    goLines.set(newest, newestMod.goVersion);
  }

  // The versions an update is most likely to move to: the highest that is not retracted, and the
  // highest release that is not.
  const likely = new Set(
    [
      listing.versions.find((version) => !isRetracted(version, retractions)),
      listing.versions.find(
        (version) => !isPrerelease(version) && !isRetracted(version, retractions),
      ),
    ].flatMap((version) => (version ? [version] : [])),
  );
  const candidates = [...likely].filter((version) => version !== newest);

  for (const version of candidates) {
    const file = await soft(version);

    if (file?.goVersion) {
      goLines.set(version, file.goVersion);
    }
  }

  const times = releaseTime ? await timesOf(likely, releaseTime, signal) : undefined;

  return {
    goLines,
    retractions,
    status: 'found',
    versions: listing.versions,
    ...(newestMod?.deprecated ? { deprecated: newestMod.deprecated } : {}),
    ...(times ? { times } : {}),
  };
}

/**
 * The questions to put to OSV: each recorded release version, for at most `MAX_LOOKUPS` modules, but
 * what was already checked is kept and not asked again. A failed or incomplete answer is asked again.
 */
export function planAudits(
  projects: readonly ProjectSummary[],
  audits: ReadonlyMap<string, AuditResult>,
  isPrivate: (path: string) => boolean,
): OsvQuery[] {
  const modules = [...askable(projects, 'audits', isPrivate).entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  );

  return modules.slice(0, MAX_LOOKUPS).flatMap(([name, versions]) =>
    [...versions]
      .sort((left, right) => compareVersions(left, right))
      .filter((version) => audits.get(auditKey(name, version))?.status !== 'checked')
      .map((version) => ({ name, version })),
  );
}

export type { AuditRun } from '../../../../src/family/extension/auditRun';

/**
 * Asks OSV about each module and version, a batch at a time, by the family's `auditInBatches`, with
 * this ecosystem's own check of a record against a version. Rejects with an abort error when the
 * signal aborts.
 */
export function auditModules(run: AuditRun, queries: readonly OsvQuery[]): Promise<void> {
  return auditInBatches(run, queries, assess, WORKERS);
}

/** The time of each version, leaving out one whose time cannot be read; an abort is not that. */
async function timesOf(
  versions: ReadonlySet<string>,
  releaseTime: (version: string) => Promise<string>,
  signal?: AbortSignal,
): Promise<Map<string, string>> {
  const times = new Map<string, string>();

  for (const version of versions) {
    try {
      times.set(version, await releaseTime(version));
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) {
        throw error;
      }
    }
  }

  return times;
}
