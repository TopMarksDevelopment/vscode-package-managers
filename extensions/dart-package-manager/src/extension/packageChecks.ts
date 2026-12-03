import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { auditKey } from '../../../../src/family/extension/auditResults';
import { auditInBatches } from '../../../../src/family/extension/auditRun';
import type { AuditRun } from '../../../../src/family/extension/auditRun';
import { isAbortError } from '../../../../src/family/extension/concurrency';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import type { ProjectSummary } from '../shared/model';
import { assess } from './advisories';
import { isPubDev } from './hostedUrl';
import type { PackageLookup } from './installedPackages';
import type { OsvQuery } from './osv';
import type { Discovery, RepositoryRoute } from './projects';
import { declarationKey } from './projects';
import type { Listing, RepositoryAdvisories } from './repository';
import { NotFoundError } from './repository';
import { compareVersionText } from './versions';

export type { AuditRun } from '../../../../src/family/extension/auditRun';

/**
 * The most packages asked about in the background at once. A repository chooses its dependencies,
 * and each package is a request, so a file that names a hundred thousand must not become a hundred
 * thousand requests. The rest are named as not looked up, never as missing.
 */
export const MAX_LOOKUPS = 1000;

/** What one lookup is kept under: the repository's address and the name asked of it. */
export function lookupKeyOf(route: Pick<RepositoryRoute, 'name' | 'url'>): string {
  return `${route.url}\n${route.name}`;
}

/** A package to be asked of a repository, by the key its answer is kept under. */
export interface Asked {
  readonly key: string;
  readonly route: RepositoryRoute;
}

/**
 * The declarations a repository may be asked about, each with its baseline (the locked version),
 * from what discovery routed: a git, path, SDK or overridden dependency has no route, and a
 * declaration pub would refuse has none either, so nothing else is ever sent anywhere.
 */
function declared(
  projects: readonly ProjectSummary[],
  discovery: Pick<Discovery, 'declarations'>,
): Map<string, { readonly route: RepositoryRoute; readonly versions: Set<string> }> {
  const found = new Map<string, { route: RepositoryRoute; versions: Set<string> }>();

  for (const project of projects) {
    for (const reference of project.packages) {
      const route = discovery.declarations.get(
        declarationKey(project.uri, reference.section, reference.name),
      );

      if (route && reference.skippedReason === undefined) {
        const key = lookupKeyOf(route);
        const entry = found.get(key) ?? { route, versions: new Set<string>() };

        if (reference.locked !== undefined) {
          entry.versions.add(reference.locked);
        }

        found.set(key, entry);
      }
    }
  }

  return found;
}

/** Forgets what was learnt about packages no project declares any more. */
export function pruneLookups(
  discovery: Pick<Discovery, 'declarations'>,
  lookups: Map<string, PackageLookup>,
): void {
  const kept = new Set([...discovery.declarations.values()].map(lookupKeyOf));

  for (const key of lookups.keys()) {
    if (!kept.has(key)) {
      lookups.delete(key);
    }
  }
}

/**
 * The packages to ask about: each one a project declares that a repository may be asked for. What
 * was found is kept; anything else is asked again, because a package may since have been published
 * and a failed request may since have recovered. Those beyond `MAX_LOOKUPS` are recorded, without
 * the network, as not looked up.
 */
export function planLookups(
  discovery: Pick<Discovery, 'declarations'>,
  lookups: Map<string, PackageLookup>,
): Asked[] {
  const routes = new Map<string, RepositoryRoute>();

  for (const route of discovery.declarations.values()) {
    routes.set(lookupKeyOf(route), route);
  }

  const pending = [...routes]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .filter(([key]) => lookups.get(key)?.status !== 'found')
    .map(([key, route]): Asked => ({ key, route }));

  for (const { key } of pending.slice(MAX_LOOKUPS)) {
    lookups.set(key, {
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
  readonly listing: (route: RepositoryRoute, signal: AbortSignal) => Promise<Listing>;
  readonly lookups: Map<string, PackageLookup>;
  /** Called after each result is recorded, so the view can show it. */
  readonly onProgress: () => void;
  readonly signal: AbortSignal;
}

/**
 * Asks each repository about each package and records the answer. Rejects with an abort error when
 * the signal aborts. Every other failure is recorded against the package it was about, so none is
 * ever reported as missing, or as up to date, because a request went wrong.
 */
export async function checkPackages(run: CheckRun, asked: readonly Asked[]): Promise<void> {
  if (run.isCurrent()) {
    for (const { key } of asked) {
      if (run.lookups.get(key)?.status !== 'found') {
        run.lookups.set(key, { status: 'pending' });
      }
    }

    run.onProgress();
  }

  await Promise.all(
    asked.map(async ({ key, route }) => {
      const lookup = await lookUp(run, key, route);

      if (run.isCurrent() && lookup) {
        run.lookups.set(key, lookup);
        run.onProgress();
      }
    }),
  );

  run.signal.throwIfAborted();
}

async function lookUp(
  run: CheckRun,
  key: string,
  route: RepositoryRoute,
): Promise<PackageLookup | undefined> {
  try {
    return { listing: await run.listing(route, run.signal), status: 'found' };
  } catch (error) {
    if (isAbortError(error)) {
      // Cut short, not answered: leave no lookup that reads as still pending.
      if (run.lookups.get(key)?.status === 'pending') {
        run.lookups.delete(key);
      }

      return undefined;
    }

    return error instanceof NotFoundError
      ? { message: toErrorMessage(error), status: 'notFound' }
      : { message: toErrorMessage(error), status: 'failed' };
  }
}

/**
 * The questions to put to OSV: each locked version of each package that **pub.dev itself** hosts,
 * for at most `MAX_LOOKUPS` packages, and none at all in an untrusted workspace. A package of any
 * other repository is never here, since its name may be private, and a mirror's word for a version
 * need not be pub.dev's. What was already checked is kept and not asked again; a failed or
 * incomplete answer is asked again.
 */
export function planAudits(
  projects: readonly ProjectSummary[],
  discovery: Pick<Discovery, 'declarations'>,
  audits: ReadonlyMap<string, AuditResult>,
  trusted: boolean,
): OsvQuery[] {
  if (!trusted) {
    return [];
  }

  const packages = [...declared(projects, discovery).values()]
    .filter(({ route }) => isPubDev(route.url))
    .sort((left, right) =>
      left.route.name < right.route.name ? -1 : left.route.name > right.route.name ? 1 : 0,
    );
  const byName = new Map<string, Set<string>>();

  for (const { route, versions } of packages) {
    byName.set(route.name, new Set([...(byName.get(route.name) ?? []), ...versions]));
  }

  return [...byName].slice(0, MAX_LOOKUPS).flatMap(([name, versions]) =>
    [...versions]
      .sort(compareVersionText)
      .filter((version) => audits.get(auditKey(name, version))?.status !== 'checked')
      .map((version) => ({ name, version })),
  );
}

/**
 * Asks OSV about each package and version, a batch at a time, by the family's `auditInBatches`,
 * with this ecosystem's own check of a record against a version. Rejects with an abort error when
 * the signal aborts.
 */
export function auditPackages(run: AuditRun, queries: readonly OsvQuery[]): Promise<void> {
  return auditInBatches(run, queries, assess);
}

/** A package of a third-party repository whose advisories are to be asked, and for which versions. */
export interface RepositoryAdvisoryItem {
  readonly key: string;
  readonly route: RepositoryRoute;
  readonly versions: readonly string[];
}

/** The key a repository's own answer for one version is kept under: apart from OSV's. */
export function repositoryAuditKey(route: RepositoryRoute, version: string): string {
  return auditKey(lookupKeyOf(route), version);
}

/**
 * The packages whose own repository is asked for advisories (decision D4): only in a trusted
 * workspace, only for a repository that is not pub.dev (OSV is asked for that), only once its
 * listing has said it serves them (`advisoriesUpdated`), and only for locked versions not yet
 * checked. No token is sent in this version, so a repository that wants one answers 401 and its
 * packages are unchecked.
 */
export function planRepositoryAdvisories(
  projects: readonly ProjectSummary[],
  discovery: Pick<Discovery, 'declarations'>,
  lookups: ReadonlyMap<string, PackageLookup>,
  audits: ReadonlyMap<string, AuditResult>,
  trusted: boolean,
): RepositoryAdvisoryItem[] {
  if (!trusted) {
    return [];
  }

  return [...declared(projects, discovery)]
    .filter(([, { route }]) => !isPubDev(route.url))
    .flatMap(([key, { route, versions }]) => {
      const lookup = lookups.get(key);
      const pending = [...versions]
        .sort(compareVersionText)
        .filter((version) => audits.get(repositoryAuditKey(route, version))?.status !== 'checked');

      return lookup?.status === 'found' && lookup.listing.advisoriesUpdated && pending.length > 0
        ? [{ key, route, versions: pending }]
        : [];
    })
    .slice(0, MAX_LOOKUPS);
}

export interface RepositoryAuditRun {
  readonly advisories: (
    route: RepositoryRoute,
    signal: AbortSignal,
  ) => Promise<RepositoryAdvisories>;
  readonly audits: Map<string, AuditResult>;
  readonly isCurrent: () => boolean;
  readonly onProgress: () => void;
  readonly signal: AbortSignal;
}

/**
 * Asks each repository for its own advisories of a package once, and checks the records against
 * each locked version. A failure, a record that cannot be read and an answer that is not the whole
 * leave only the packages they were about unchecked, with the reason; nothing is ever recorded as
 * clear because a request went wrong. Rejects with an abort error when the signal aborts.
 */
export async function checkRepositoryAdvisories(
  run: RepositoryAuditRun,
  items: readonly RepositoryAdvisoryItem[],
): Promise<void> {
  await Promise.all(
    items.map(async ({ route, versions }) => {
      const record = (result: AuditResult): void => {
        if (run.isCurrent()) {
          for (const version of versions) {
            run.audits.set(repositoryAuditKey(route, version), result);
          }

          run.onProgress();
        }
      };

      try {
        const answer = await run.advisories(route, run.signal);

        if (answer.incomplete) {
          record({ status: 'incomplete' });
          return;
        }

        for (const version of versions) {
          const { affecting, unreadable } = assess(answer.advisories, route.name, version);

          if (run.isCurrent()) {
            run.audits.set(repositoryAuditKey(route, version), {
              findings: affecting,
              status: 'checked',
              unreadable,
            });
          }
        }

        if (run.isCurrent()) {
          run.onProgress();
        }
      } catch (error) {
        if (isAbortError(error)) {
          throw error;
        }

        record({ message: toErrorMessage(error), status: 'failed' });
      }
    }),
  );
  run.signal.throwIfAborted();
}
