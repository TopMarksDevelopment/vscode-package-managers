import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import { isAbortError } from '../../../../src/family/extension/concurrency';
import type { LookupStatus, ProjectSummary } from '../shared/model';
import type { Advisory } from './advisories';
import {
  CredentialWithheldError,
  RepositoryError,
  UnsupportedRepositoryError,
} from './composerRepository';
import type { PackageRelease } from './packagist';
import { routeFor } from './repositories';
import type { PackageRoute, RepositorySlot, RouteStep } from './repositories';
import type { ProjectSources } from './sources';

/** What the repositories said about one package name, kept by the host and turned into state on demand. */
export interface PackageLookup {
  /** Packagist's advisories for the package, once asked for; undefined until then. */
  readonly advisories?: readonly Advisory[];
  /** Why the advisories could not be fetched, which leaves the package unchecked. */
  readonly auditError?: string;
  /** What supplied the releases: Packagist, or the repositories named here. */
  readonly from?: readonly string[];
  readonly message?: string;
  /** Packagist supplied it, so Packagist's advisories apply; no other repository's are read. */
  readonly onPackagist?: boolean;
  readonly releases: readonly PackageRelease[];
  /** The route the answer is for, so a route that changes asks again. */
  readonly routeKey?: string;
  readonly status: Exclude<LookupStatus, 'pending'>;
}

export const NOT_ON_PACKAGIST =
  'Not found on Packagist. It may be private or come from another repository.';

type AskableStep = Exclude<RouteStep, { kind: 'unqueried' }>;

export type LookupPlan =
  | { readonly kind: 'ask'; readonly project: ProjectSummary; readonly route: PackageRoute }
  | { readonly kind: 'skip'; readonly lookup: PackageLookup };

interface Declaration {
  readonly local: boolean;
  readonly project: ProjectSummary;
}

function declarations(name: string, projects: readonly ProjectSummary[]): Declaration[] {
  return projects.flatMap((project) =>
    project.packages
      .filter((entry) => entry.name === name)
      .map((entry) => ({ local: entry.local, project })),
  );
}

/** Whether Packagist is a place to look for this declaration at all. */
const asksPackagist = (declaration: Declaration): boolean =>
  !declaration.local && !declaration.project.packagistDisabled;

const PACKAGIST_ONLY: readonly RepositorySlot[] = [
  { label: 'Packagist', name: 'packagist.org', origin: 'default', packagist: true },
];

function routeOf(
  name: string,
  project: ProjectSummary,
  sources: ReadonlyMap<string, ProjectSources>,
): PackageRoute {
  const own = sources.get(project.uri);

  return routeFor(name, own?.slots ?? PACKAGIST_ONLY, own?.ignored ?? 0);
}

/**
 * Decides, without any network, where a package is looked up. It is routed through the first project
 * that declares it as a package a registry knows, using that project's repositories in the order
 * Composer searches them. A package that is only a local path, or whose route has nothing the
 * manager can ask, is skipped with the reason.
 */
export function planLookup(
  name: string,
  projects: readonly ProjectSummary[],
  sources: ReadonlyMap<string, ProjectSources>,
): LookupPlan {
  const declared = declarations(name, projects);
  const first = declared.find(({ local }) => !local);

  if (!first) {
    return {
      kind: 'skip',
      lookup: {
        message: 'Installed from a local path, so no registry knows it.',
        releases: [],
        status: 'skipped',
      },
    };
  }

  const route = routeOf(name, first.project, sources);

  if (route.steps.length === 0) {
    return {
      kind: 'skip',
      lookup: {
        message: route.emptyReason ?? 'No repository applies to it.',
        releases: [],
        routeKey: route.key,
        status: 'skipped',
      },
    };
  }

  if (route.steps.every((step) => step.kind === 'unqueried')) {
    return {
      kind: 'skip',
      lookup: unansweredLookup(
        route,
        [],
        route.steps.flatMap((step) => (step.kind === 'unqueried' ? [step] : [])),
      ),
    };
  }

  return { kind: 'ask', project: first.project, route };
}

/**
 * The projects that declare a package against a different route than the one its lookup took, which
 * is the first project's: what is shown is not necessarily what Composer resolves for them.
 */
export function routeWarnings(
  projects: readonly ProjectSummary[],
  sources: ReadonlyMap<string, ProjectSources>,
): string[] {
  const warnings: string[] = [];
  const names = new Set(projects.flatMap((project) => project.packages.map((entry) => entry.name)));

  for (const name of [...names].sort()) {
    const remote = declarations(name, projects).filter(({ local }) => !local);
    const [first] = remote;

    if (!first || remote.length < 2) {
      continue;
    }

    const key = routeOf(name, first.project, sources).key;
    const others = remote
      .filter(({ project }) => routeOf(name, project, sources).key !== key)
      .map(({ project }) => project.name);

    if (others.length > 0) {
      warnings.push(
        `${name} was looked up through the repositories of ${first.project.name}. ${others.join(', ')} declare${others.length === 1 ? 's' : ''} it against a different set, so what is shown may not be what Composer resolves there.`,
      );
    }
  }

  return warnings;
}

/** One request to a repository for a package: its releases, or undefined when it does not have it. */
export type AskRepository = (step: AskableStep) => Promise<readonly PackageRelease[] | undefined>;

/**
 * Looks the package up where its route says, in order. A repository that is canonical (the default)
 * and has the package is the only one its releases come from, as in Composer; one that is not adds
 * its releases and the search goes on. A failure is a failure, never "missing", because a request
 * that went wrong could have been the one that had it, and so is an answer from a repository asked
 * without the credential the user holds for it, before trust. A repository that cannot be asked is not
 * the answer unless its `only` names the package, but it is why a package that nothing else has is
 * skipped and not reported as missing.
 */
export async function resolveRoute(
  route: PackageRoute,
  ask: AskRepository,
): Promise<PackageLookup> {
  const releases: PackageRelease[] = [];
  const from: string[] = [];
  const consulted: string[] = [];
  const unknown: { readonly label: string; readonly reason: string }[] = [];
  let onPackagist = false;

  for (const step of route.steps) {
    if (step.kind === 'unqueried') {
      unknown.push(step);

      if (step.claims) {
        break;
      }

      continue;
    }

    const label = step.kind === 'packagist' ? 'Packagist' : step.label;
    let answer: readonly PackageRelease[] | undefined;

    try {
      answer = await ask(step);
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }

      if (error instanceof UnsupportedRepositoryError) {
        unknown.push({ label, reason: error.message });
        continue;
      }

      // Not a failure, and not "not found": the answer waits for trust, and nothing later is asked.
      if (error instanceof CredentialWithheldError) {
        return {
          message: `${label} ${error.message}.`,
          releases: [],
          routeKey: route.key,
          status: 'skipped',
        };
      }

      return failedLookup(
        step.kind === 'packagist'
          ? `Packagist could not be asked: ${toErrorMessage(error)}`
          : error instanceof RepositoryError
            ? `${label} ${error.message}.`
            : `${label} could not be asked.`,
        route.key,
      );
    }

    consulted.push(label);

    if (!answer) {
      continue;
    }

    for (const release of answer) {
      if (!releases.some((known) => known.version === release.version)) {
        releases.push(release);
      }
    }

    from.push(label);
    onPackagist ||= step.kind === 'packagist';

    if (step.canonical !== false) {
      break;
    }
  }

  return releases.length > 0
    ? {
        from,
        releases,
        routeKey: route.key,
        status: 'found',
        ...(onPackagist ? { onPackagist: true } : {}),
      }
    : unansweredLookup(route, consulted, unknown);
}

/** No repository had the package: missing, or skipped when one it could be in cannot be asked. */
function unansweredLookup(
  route: PackageRoute,
  consulted: readonly string[],
  unknown: readonly { readonly label: string; readonly reason: string }[],
): PackageLookup {
  const notIn = consulted.length > 0 ? `Not found in ${consulted.join(', ')}. ` : '';
  const base = { releases: [], routeKey: route.key };

  if (unknown.length > 0) {
    return {
      ...base,
      message: `${notIn}It may come from ${unknown.map(({ label, reason }) => `${label} (${reason})`).join(', ')}, which this manager cannot query.`,
      status: 'skipped',
    };
  }

  if (route.ignored > 0) {
    return {
      ...base,
      message: `${notIn}This workspace's own repositories are ignored until it is trusted, and one of them may supply it.`,
      status: 'skipped',
    };
  }

  return {
    ...base,
    message:
      consulted.length === 1 && consulted[0] === 'Packagist'
        ? NOT_ON_PACKAGIST
        : `Not found in ${consulted.join(', ')}.`,
    status: 'notFound',
  };
}

export function failedLookup(message: string, routeKey?: string): PackageLookup {
  return { message, releases: [], status: 'failed', ...(routeKey ? { routeKey } : {}) };
}

/** The lookup with Packagist's advisories for it; an earlier failure to fetch them is forgotten. */
export function withAdvisories(
  lookup: PackageLookup,
  advisories: readonly Advisory[],
): PackageLookup {
  const { advisories: _stale, auditError: _failed, ...rest } = lookup;
  return { ...rest, advisories };
}

/** The lookup with the reason its advisories could not be fetched, dropping any older ones. */
export function withAuditError(lookup: PackageLookup, auditError: string): PackageLookup {
  const { advisories: _stale, ...rest } = lookup;
  return { ...rest, auditError };
}

/**
 * The packages worth asking Packagist for advisories about: ones it supplied, with a locked version
 * in a project that uses it. Anything else is not sent, which also keeps private names off the wire.
 */
export function namesToAudit(
  projects: readonly ProjectSummary[],
  lookups: ReadonlyMap<string, PackageLookup>,
): string[] {
  const names = new Set<string>();

  for (const project of projects) {
    for (const entry of project.packages) {
      const lookup = lookups.get(entry.name);

      if (
        entry.baseline &&
        lookup?.status === 'found' &&
        lookup.onPackagist &&
        asksPackagist({ local: entry.local, project })
      ) {
        names.add(entry.name);
      }
    }
  }

  return [...names];
}
