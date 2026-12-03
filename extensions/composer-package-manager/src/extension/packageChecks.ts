import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import { isAbortError } from '../../../../src/family/extension/concurrency';
import type { ProjectSummary } from '../shared/model';
import type { RepositoryClients } from './composerRepository';
import { Credentials } from './credentials';
import { namesToAudit, planLookup, resolveRoute, withAdvisories, withAuditError } from './lookups';
import type { AskRepository, PackageLookup } from './lookups';
import { ADVISORY_BATCH_SIZE } from './packagist';
import type { PackageRelease, Packagist } from './packagist';
import type { PackageRoute, RouteStep } from './repositories';
import type { ProjectSources } from './sources';

/** A package to be looked up, and where: the route of the first project that declares it. */
export interface PendingLookup {
  readonly name: string;
  readonly projectUri: string;
  readonly route: PackageRoute;
}

/**
 * How one repository is asked about one package: Packagist without any credential, any other with
 * those of the project the lookup is routed through, which reach only the host they name.
 */
export function createAsk(ports: {
  readonly credentials: (projectUri: string) => Credentials | undefined;
  readonly packagist: () => Packagist;
  readonly repositories: () => RepositoryClients;
}): CheckRun['ask'] {
  return (projectUri, step, name, signal) =>
    step.kind === 'packagist'
      ? ports.packagist().findReleases(name, signal)
      : ports
          .repositories()
          .lookUp(step.url, ports.credentials(projectUri) ?? Credentials.none, name, signal);
}

/** Everything a round of checks reads and writes, so it can run without VS Code. */
export interface CheckRun {
  /**
   * Asks one repository about one package for a project, with the credentials that project would
   * use. Packagist is asked without any.
   */
  readonly ask: (
    projectUri: string,
    step: Exclude<RouteStep, { kind: 'unqueried' }>,
    name: string,
    signal: AbortSignal,
  ) => Promise<readonly PackageRelease[] | undefined>;
  /** False once a newer refresh has superseded this one, after which nothing is recorded. */
  readonly isCurrent: () => boolean;
  readonly lookups: Map<string, PackageLookup>;
  /** Called after each result is recorded, so the view can show it. */
  readonly onProgress: () => void;
  readonly packagist: Packagist;
  readonly projects: readonly ProjectSummary[];
  readonly signal: AbortSignal;
}

function declaredNames(projects: readonly ProjectSummary[]): Set<string> {
  return new Set(projects.flatMap((project) => project.packages.map((entry) => entry.name)));
}

/** Forgets what was learnt about packages no project declares any more. */
export function pruneLookups(
  projects: readonly ProjectSummary[],
  lookups: Map<string, PackageLookup>,
): void {
  const names = declaredNames(projects);

  for (const name of lookups.keys()) {
    if (!names.has(name)) {
      lookups.delete(name);
    }
  }
}

/**
 * Records, without the network, the packages that are not asked about, and returns those that are.
 * A package already found is kept while its route is the same; any other is asked again, because a
 * missing package may since have been published, a failed request may since have recovered, and a
 * route that changed (a repository added, a workspace trusted) may answer differently.
 */
export function planLookups(
  projects: readonly ProjectSummary[],
  lookups: Map<string, PackageLookup>,
  sources: ReadonlyMap<string, ProjectSources> = new Map(),
): PendingLookup[] {
  const pending: PendingLookup[] = [];

  for (const name of declaredNames(projects)) {
    const plan = planLookup(name, projects, sources);

    if (plan.kind === 'skip') {
      lookups.set(name, plan.lookup);
      continue;
    }

    const kept = lookups.get(name);

    if (kept?.status !== 'found' || kept.routeKey !== plan.route.key) {
      pending.push({ name, projectUri: plan.project.uri, route: plan.route });
    }
  }

  return pending;
}

/**
 * Looks each package up along its route, then asks Packagist for the advisories of those it
 * supplied. Rejects with an abort error when the signal aborts. Every other failure is recorded
 * against the packages it affects, so none is ever reported as missing or as safe because a request
 * went wrong.
 */
export async function checkPackages(
  run: CheckRun,
  pending: readonly PendingLookup[],
): Promise<void> {
  await Promise.all(
    pending.map(async ({ name, projectUri, route }) => {
      const lookup = await lookUp(run, name, projectUri, route);

      if (run.isCurrent() && lookup) {
        run.lookups.set(name, lookup);
        run.onProgress();
      }
    }),
  );
  run.signal.throwIfAborted();
  await auditPackages(run);
}

async function lookUp(
  run: CheckRun,
  name: string,
  projectUri: string,
  route: PackageRoute,
): Promise<PackageLookup | undefined> {
  const ask: AskRepository = (step) => run.ask(projectUri, step, name, run.signal);

  try {
    return await resolveRoute(route, ask);
  } catch (error) {
    if (isAbortError(error)) {
      return undefined;
    }

    throw error;
  }
}

/** A failed batch leaves its packages unchecked, with the reason, and does not stop the others. */
async function auditPackages(run: CheckRun): Promise<void> {
  const names = namesToAudit(run.projects, run.lookups);
  const batches = Array.from(
    { length: Math.ceil(names.length / ADVISORY_BATCH_SIZE) },
    (_, index) => names.slice(index * ADVISORY_BATCH_SIZE, (index + 1) * ADVISORY_BATCH_SIZE),
  );

  await Promise.all(
    batches.map(async (batch) => {
      try {
        const audited = await run.packagist.advisories(batch, run.signal);

        if (run.isCurrent()) {
          for (const [name, advisories] of audited) {
            const lookup = run.lookups.get(name);

            if (lookup) {
              run.lookups.set(name, withAdvisories(lookup, advisories));
            }
          }
        }
      } catch (error) {
        if (isAbortError(error)) {
          throw error;
        }

        if (run.isCurrent()) {
          for (const name of batch) {
            const lookup = run.lookups.get(name);

            if (lookup) {
              run.lookups.set(name, withAuditError(lookup, toErrorMessage(error)));
            }
          }
        }
      }

      if (run.isCurrent()) {
        run.onProgress();
      }
    }),
  );
}
