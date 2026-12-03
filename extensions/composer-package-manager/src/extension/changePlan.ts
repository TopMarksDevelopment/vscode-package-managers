import type {
  DependencyKind,
  InstalledPackage,
  PackageInstall,
  ProjectSummary,
  RepositorySource,
} from '../shared/model';
import { isReservedRepositoryId, isValidRepositoryId } from '../shared/names';
import type { RepositoryType } from '../shared/names';
import { commandAddress } from './composerCommands';
import type { ComposerChange } from './composerCommands';
import { sameVersion, updateRoute } from './updates';

/** What the lock or the manifest should say once a step has run, so a different result is noticed. */
export interface Expectation {
  /** The locked version before the step, when there was one. */
  readonly before?: string;
  /** The constraint a `require` writes, which is all there is to check in a project with no lock. */
  readonly constraint?: string;
  readonly name: string;
  readonly removed?: boolean;
  /** The release the step aims at. */
  readonly version?: string;
}

/** What a project's `composer.json` should declare once a repository step has run. */
export interface SourceExpectation {
  /** What an Add writes. It stays in the host: it is compared with, and never repeated. */
  readonly address?: string;
  readonly declared: boolean;
  readonly id: string;
  /** Absent means `composer`. */
  readonly repositoryType?: RepositoryType;
}

export interface PlannedStep {
  readonly change: ComposerChange;
  readonly expectations: readonly Expectation[];
  readonly project: ProjectSummary;
  /** Set on a step that switches Packagist off or on, judged by what the manifest declares. */
  readonly packagist?: { readonly off: boolean };
  /** Set on a step that adds or removes a repository, which is judged by what the manifest declares. */
  readonly source?: SourceExpectation;
}

export interface SkippedChange {
  readonly name: string;
  /** Absent when the whole package is left out, not one project. */
  readonly project?: string;
  readonly reason: string;
}

/** What a request comes to, from the host's own view: a location it did not discover is ignored. */
export interface Plan {
  readonly skipped: readonly SkippedChange[];
  readonly steps: readonly PlannedStep[];
}

const withoutPrefix = (version: string): string => version.replace(/^v/iu, '');

function chosenProjects(
  projects: readonly ProjectSummary[],
  uris: readonly string[],
): ProjectSummary[] {
  const chosen = new Set(uris);
  return projects.filter((project) => chosen.has(project.uri));
}

function declarationsOf(project: ProjectSummary, id: string): ProjectSummary['packages'] {
  return project.packages.filter((entry) => entry.name === id);
}

function blockedReasonOf(declarations: ProjectSummary['packages']): string | undefined {
  return declarations.find((entry) => entry.changeBlockedReason)?.changeBlockedReason;
}

function installOf(
  packages: readonly InstalledPackage[],
  id: string,
  project: ProjectSummary,
): PackageInstall | undefined {
  return packages
    .find((entry) => entry.id === id)
    ?.installs.find((install) => install.projectUri === project.uri);
}

function requireStep(
  project: ProjectSummary,
  change: {
    readonly kind: PackageInstall['kind'];
    readonly name: string;
    readonly version: string;
  },
  before: string | undefined,
): PlannedStep {
  return {
    change: { ...change, noUpdate: !project.hasLock, type: 'require' },
    expectations: [
      {
        constraint: `^${withoutPrefix(change.version)}`,
        name: change.name,
        version: change.version,
        ...(before ? { before } : {}),
      },
    ],
    project,
  };
}

/** The same step with dependencies allowed to move; see the design's account of a package held back. */
export function allowDependencyMoves(step: PlannedStep): PlannedStep | undefined {
  const { change } = step;

  return change.type === 'remove' ||
    change.type === 'addRepository' ||
    change.type === 'removeRepository' ||
    change.type === 'switchPackagist' ||
    (change.type === 'require' && change.noUpdate) ||
    change.withDependencies
    ? undefined
    : { ...step, change: { ...change, withDependencies: true } };
}

export function planInstall(request: {
  readonly id: string;
  /** The section a package no project declares yet goes in; a project that declares it is left to say. */
  readonly kind?: DependencyKind;
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  readonly projectUris: readonly string[];
  readonly version: string;
}): Plan {
  const steps: PlannedStep[] = [];
  const skipped: SkippedChange[] = [];

  for (const project of chosenProjects(request.projects, request.projectUris)) {
    const declarations = declarationsOf(project, request.id);
    const blocked = blockedReasonOf(declarations);

    if (blocked) {
      skipped.push({ name: request.id, project: project.name, reason: blocked });
      continue;
    }

    if (request.kind && declarations.length > 0) {
      skipped.push({
        name: request.id,
        project: project.name,
        reason: `It is already declared in ${project.name}, so it is not moved to another section here. Remove it first.`,
      });
      continue;
    }

    const install = installOf(request.packages, request.id, project);

    // The version the host itself offered is an update, and takes the narrowest route to it.
    if (
      install?.updateVersion &&
      install.baseline &&
      sameVersion(install.updateVersion, request.version)
    ) {
      steps.push(updateStep(project, request.id, install, install.updateVersion, install.baseline));
      continue;
    }

    steps.push(
      requireStep(
        project,
        {
          kind: declarations[0]?.kind ?? request.kind ?? 'runtime',
          name: request.id,
          version: request.version,
        },
        install?.locked,
      ),
    );
  }

  return { skipped, steps };
}

export function planUninstall(request: {
  readonly id: string;
  readonly projects: readonly ProjectSummary[];
  readonly projectUris: readonly string[];
}): Plan {
  const steps: PlannedStep[] = [];
  const skipped: SkippedChange[] = [];

  for (const project of chosenProjects(request.projects, request.projectUris)) {
    const declarations = declarationsOf(project, request.id);
    const declared = declarations[0];

    if (!declared) {
      continue;
    }

    const blocked = blockedReasonOf(declarations);

    if (blocked) {
      skipped.push({ name: request.id, project: project.name, reason: blocked });
      continue;
    }

    steps.push({
      change: { kind: declared.kind, name: request.id, noUpdate: !project.hasLock, type: 'remove' },
      expectations: [{ name: request.id, removed: true }],
      project,
    });
  }

  return { skipped, steps };
}

/** One package moved to `target` by the narrowest command that does it. */
function updateStep(
  project: ProjectSummary,
  name: string,
  install: PackageInstall,
  target: string,
  baseline: string,
): PlannedStep {
  return updateRoute(install.constraint, target, baseline) === 'constraint'
    ? requireStep(project, { kind: install.kind, name, version: target }, baseline)
    : {
        change: { names: [name], type: 'update' },
        expectations: [{ before: baseline, name, version: target }],
        project,
      };
}

/**
 * Lock-only updates share one command per project. A constraint change is a step of its own, and
 * never made when `lockOnly` is set.
 */
export function planUpdate(request: {
  readonly ids: readonly string[];
  readonly lockOnly: boolean;
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  readonly projectUris: readonly string[];
}): Plan {
  const steps: PlannedStep[] = [];
  const skipped: SkippedChange[] = [];
  const ids = [...new Set(request.ids)];

  for (const project of chosenProjects(request.projects, request.projectUris)) {
    const lockNames: string[] = [];
    const lockExpectations: Expectation[] = [];
    const constraintSteps: PlannedStep[] = [];

    for (const id of ids) {
      const install = installOf(request.packages, id, project);

      if (!install) {
        continue;
      }

      if (install.changeBlockedReason) {
        skipped.push({ name: id, project: project.name, reason: install.changeBlockedReason });
        continue;
      }

      if (!install.updateVersion || !install.baseline || install.local) {
        continue;
      }

      if (
        updateRoute(install.constraint, install.updateVersion, install.baseline) !== 'constraint'
      ) {
        lockNames.push(id);
        lockExpectations.push({
          before: install.baseline,
          name: id,
          version: install.updateVersion,
        });
      } else if (request.lockOnly) {
        skipped.push({
          name: id,
          project: project.name,
          reason: `${install.updateNote ?? 'Needs a new constraint.'} Update all leaves it; update it on its own.`,
        });
      } else {
        constraintSteps.push(
          requireStep(
            project,
            { kind: install.kind, name: id, version: install.updateVersion },
            install.baseline,
          ),
        );
      }
    }

    if (lockNames.length > 0) {
      steps.push({
        change: { names: lockNames, type: 'update' },
        expectations: lockExpectations,
        project,
      });
    }

    steps.push(...constraintSteps);
  }

  return { skipped, steps };
}

/**
 * What the host marked each install with, and nothing the webview sent beyond which to look at.
 * `inOneCommand` batches a project's packages of one section; see the design for what that costs.
 */
export function planConsolidate(request: {
  readonly ids: readonly string[];
  readonly inOneCommand?: boolean;
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  readonly projectUris: readonly string[];
}): Plan {
  const steps: PlannedStep[] = [];
  const skipped: SkippedChange[] = [];
  const chosen = chosenProjects(request.projects, request.projectUris);

  for (const id of new Set(request.ids)) {
    const consolidation = request.packages.find((entry) => entry.id === id)?.consolidation;
    const declaring = chosen.filter((project) => installOf(request.packages, id, project));

    if (!consolidation || declaring.length === 0) {
      continue;
    }

    if (consolidation.kind === 'unavailable') {
      skipped.push({ name: id, reason: consolidation.reason });
      continue;
    }

    for (const project of declaring) {
      const install = installOf(request.packages, id, project);
      const marked = install?.consolidation;
      const blocked = install?.changeBlockedReason;

      if (!install || !marked) {
        continue;
      }

      if (blocked) {
        skipped.push({ name: id, project: project.name, reason: blocked });
        continue;
      }

      if (marked.kind === 'hold') {
        skipped.push({ name: id, project: project.name, reason: marked.reason });
        continue;
      }

      steps.push({
        change: {
          constraint: marked.constraint,
          kind: install.kind,
          name: id,
          noUpdate: !project.hasLock,
          type: 'require',
        },
        expectations: [{ constraint: marked.constraint, name: id }],
        project,
      });
    }
  }

  return { skipped, steps: request.inOneCommand ? batchRequires(steps) : steps };
}

/**
 * Consolidate's steps, a project's packages of one section merged into one, in the order each
 * group's first member appeared. Every step it makes is a single constrained `require`.
 */
function batchRequires(steps: readonly PlannedStep[]): PlannedStep[] {
  const groups = new Map<string, PlannedStep[]>();

  for (const step of steps) {
    const key = `${step.project.uri}\n${'kind' in step.change ? step.change.kind : ''}`;
    groups.set(key, [...(groups.get(key) ?? []), step]);
  }

  return [...groups.values()].map((group) => {
    const [first] = group as [PlannedStep, ...PlannedStep[]];
    const requirements = group.flatMap(({ change }) =>
      change.type === 'require' && 'constraint' in change
        ? [{ constraint: change.constraint, name: change.name }]
        : [],
    );

    return first.change.type === 'require' &&
      group.length > 1 &&
      requirements.length === group.length
      ? {
          change: {
            kind: first.change.kind,
            noUpdate: first.change.noUpdate,
            requirements,
            type: 'require',
          },
          expectations: group.flatMap((step) => step.expectations),
          project: first.project,
        }
      : first;
  });
}

/**
 * Switches Packagist off in the projects named and on in the others that have it off. A project that
 * already is as asked has nothing to do.
 */
export function planPackagist(request: {
  readonly off: readonly string[];
  readonly projects: readonly ProjectSummary[];
}): Plan {
  const steps = request.projects.flatMap((project): PlannedStep[] => {
    const off = request.off.includes(project.uri);

    return off === project.packagistDisabled
      ? []
      : [
          {
            change: { off, type: 'switchPackagist' },
            expectations: [],
            packagist: { off },
            project,
          },
        ];
  });

  return { skipped: [], steps };
}

/** Said of a refusal, which is read after the id and project it names. */
const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/**
 * Adds a `composer` repository to one project. What is refused, and why, is in the design's Sources
 * section. Only the project and the rows the host itself read count, never what the webview says.
 */
export function planAddSource(request: {
  readonly address: string;
  readonly id: string;
  readonly projects: readonly ProjectSummary[];
  readonly repositoryType?: RepositoryType;
  readonly projectUri: string;
  readonly sources: readonly RepositorySource[];
}): Plan {
  const project = request.projects.find((candidate) => candidate.uri === request.projectUri);

  if (!project) {
    return { skipped: [], steps: [] };
  }

  const refuse = (reason: string): Plan => ({
    skipped: [{ name: request.id, project: project.name, reason }],
    steps: [],
  });

  if (!isValidRepositoryId(request.id)) {
    return refuse(
      'An id may use only letters, digits, dots, hyphens and underscores, start with a letter or digit, be at most 64 long, and not be only digits.',
    );
  }

  if (isReservedRepositoryId(request.id)) {
    return refuse('That id names Packagist, which a repository is not added under.');
  }

  const sameId = request.sources.filter((source) => source.id === request.id);

  if (sameId.some((source) => source.project?.uri === project.uri)) {
    return refuse(`${project.name} already declares a repository with that id. Choose another.`);
  }

  if (sameId.some((source) => source.scope === 'global')) {
    return refuse(
      'Your global config.json already declares a repository with that id, and one in a project would replace it for this project. Choose another.',
    );
  }

  const repositoryType = request.repositoryType ?? 'composer';
  const address = commandAddress(request.address, repositoryType);

  if (!address.ok) {
    return refuse(`${sentence(address.reason)}.`);
  }

  // Said only when it is not the usual one, so a composer step is what it always was.
  const named = repositoryType === 'composer' ? {} : { repositoryType };

  return {
    skipped: [],
    steps: [
      {
        change: { address: address.href, id: request.id, type: 'addRepository', ...named },
        expectations: [],
        project,
        source: { address: address.href, declared: true, id: request.id, ...named },
      },
    ],
  };
}

/**
 * Removes the repository a project declares under an id, found among the rows the host read. The
 * rows say which can go (`removeBlockedReason`); the design's Sources section says why.
 */
export function planRemoveSource(request: {
  readonly id: string;
  readonly projects: readonly ProjectSummary[];
  readonly projectUri: string;
  readonly sources: readonly RepositorySource[];
}): Plan {
  const project = request.projects.find((candidate) => candidate.uri === request.projectUri);
  const rows = request.sources.filter(
    (source) =>
      source.scope === 'project' &&
      source.id === request.id &&
      source.project?.uri === request.projectUri,
  );
  const [row] = rows;

  if (!project || !row) {
    return { skipped: [], steps: [] };
  }

  const reason =
    rows.length > 1
      ? 'It is declared more than once in this project, so removing it would leave one behind. Edit composer.json.'
      : row.removeBlockedReason;

  if (reason) {
    return { skipped: [{ name: request.id, project: project.name, reason }], steps: [] };
  }

  return {
    skipped: [],
    steps: [
      {
        change: { id: request.id, type: 'removeRepository' },
        expectations: [],
        project,
        source: { declared: false, id: request.id },
      },
    ],
  };
}
