import type {
  DependencyKind,
  InstalledPackage,
  PackageInstall,
  ProjectSummary,
} from '../shared/model';
import { isValidCrateName, isValidRequirement } from '../shared/names';
import type { CargoChange, ChangeableKind, Placement } from './cargoCommands';

/**
 * What `Cargo.toml` and `Cargo.lock` should say once a step has run, so a different result is
 * noticed and said. One per declaration the step is meant to change.
 */
export interface Expectation {
  /** The locked version before the step, when there was one. */
  readonly before?: string;
  /** The key the manifest uses, which is the crate name unless it is renamed. */
  readonly key: string;
  readonly kind: DependencyKind;
  /** The crate, which is what `Cargo.lock` is read by. */
  readonly name: string;
  readonly projectName: string;
  readonly projectUri: string;
  readonly removed?: boolean;
  /** What the manifest said before, to notice a change that a failing command made anyway. */
  readonly requirementBefore?: string;
  /** What the manifest should say. Absent for a step that touches only the lock. */
  readonly requirement?: string;
  /** The `[target.…]` table the declaration is in, so it is the one read back. */
  readonly target?: string;
  /** The version the lock should hold. */
  readonly version?: string;
}

export interface PlannedStep {
  /** The members whose requirement a `[workspace.dependencies]` edit changes, for the confirmation. */
  readonly affects?: readonly string[];
  /** The projects that should read a `Cargo.lock` once a lock file step has run. */
  readonly created?: readonly { readonly projectName: string; readonly projectUri: string }[];
  readonly change: CargoChange;
  readonly expectations: readonly Expectation[];
  /** Where Cargo runs: the first project the step is for. */
  readonly project: ProjectSummary;
}

export interface SkippedChange {
  readonly name: string;
  /** Absent when the whole crate is left out, not one project. */
  readonly project?: string;
  readonly reason: string;
}

/** What a request comes to, from the host's own view: a location it did not discover is ignored. */
export interface Plan {
  readonly skipped: readonly SkippedChange[];
  readonly steps: readonly PlannedStep[];
}

function chosenProjects(
  projects: readonly ProjectSummary[],
  uris: readonly string[],
): ProjectSummary[] {
  const chosen = new Set(uris);

  return projects.filter((candidate) => chosen.has(candidate.uri));
}

function installsOf(
  packages: readonly InstalledPackage[],
  id: string,
  project: ProjectSummary,
): PackageInstall[] {
  return (
    packages
      .find((entry) => entry.id === id)
      ?.installs.filter((candidate) => candidate.projectUri === project.uri) ?? []
  );
}

/** A declaration in a section a Cargo command can change; `workspace` entries never are. */
function changeableKind(install: PackageInstall): ChangeableKind | undefined {
  return install.kind === 'workspace' ? undefined : install.kind;
}

/** Where an existing declaration is, for Cargo: its target table, and its key when renamed. */
function placementOf(install: PackageInstall | undefined, name: string): Placement {
  return {
    ...(install?.target === undefined ? {} : { target: install.target }),
    ...(install && install.key !== name ? { rename: install.key } : {}),
  };
}

function addStep(
  project: ProjectSummary,
  name: string,
  version: string,
  kind: ChangeableKind,
  existing?: PackageInstall,
): PlannedStep {
  const placement = placementOf(existing, name);

  return {
    change: { kind, name, type: 'add', version, ...placement },
    expectations: [
      {
        key: existing?.key ?? name,
        kind,
        name,
        projectName: project.name,
        projectUri: project.uri,
        requirement: version,
        version,
        ...(existing?.baseline ? { before: existing.baseline } : {}),
        ...(existing?.requirement ? { requirementBefore: existing.requirement } : {}),
        ...(existing?.target === undefined ? {} : { target: existing.target }),
      },
    ],
    project,
  };
}

/**
 * The edit of one `[workspace.dependencies]` entry, for every member that inherits it, planned once
 * however many of them asked for it. Undefined, with the reason pushed, when it cannot be made.
 */
function workspaceStep(
  request: {
    readonly packages: readonly InstalledPackage[];
    readonly projects: readonly ProjectSummary[];
  },
  id: string,
  install: PackageInstall,
  requirement: string,
  version: string | undefined,
): PlannedStep | string {
  const entry = install.workspaceEntry;
  const root = request.projects.find((candidate) => candidate.uri === entry?.rootUri);

  if (!entry || !root) {
    return install.requirementBlockedReason ?? 'Its workspace root is not listed.';
  }

  if (root.lock.kind !== 'read') {
    return root.changeBlockedReason ?? `${root.name} has no Cargo.lock this view can read.`;
  }

  if (!isValidRequirement(requirement)) {
    return `${requirement} is not a requirement this view writes.`;
  }

  // The key is the repository's text, shown in the confirmation and the log: only a crate name.
  if (!isValidCrateName(entry.key)) {
    return 'Its key in [workspace.dependencies] is not a crate name, so this view does not change it: edit it there.';
  }

  const installs = request.packages.find((candidate) => candidate.id === id)?.installs ?? [];
  const own = installs.find(
    (candidate) =>
      candidate.projectUri === root.uri &&
      candidate.kind === 'workspace' &&
      candidate.key === entry.key,
  );
  const inheriting = installs.filter(
    (candidate) =>
      candidate.inherited &&
      candidate.key === entry.key &&
      candidate.workspaceEntry?.rootUri === root.uri,
  );

  return {
    affects: [...new Set(inheriting.map((candidate) => candidate.projectName))],
    change: { key: entry.key, name: id, requirement, type: 'workspace' },
    expectations: [
      {
        key: entry.key,
        kind: 'workspace',
        name: id,
        projectName: root.name,
        projectUri: root.uri,
        requirement,
        ...(own?.requirement ? { requirementBefore: own.requirement } : {}),
      },
      ...inheriting.map((candidate): Expectation => ({
        key: candidate.key,
        kind: candidate.kind,
        name: id,
        projectName: candidate.projectName,
        projectUri: candidate.projectUri,
        requirement,
        ...(candidate.baseline ? { before: candidate.baseline } : {}),
        ...(candidate.requirement ? { requirementBefore: candidate.requirement } : {}),
        ...(candidate.target === undefined ? {} : { target: candidate.target }),
        ...(version === undefined ? {} : { version }),
      })),
    ],
    project: root,
  };
}

/** Plans a workspace entry's edit once for each root and key, however many installs ask for it. */
function addWorkspaceStep(
  plan: { readonly skipped: SkippedChange[]; readonly steps: PlannedStep[] },
  done: Set<string>,
  request: {
    readonly packages: readonly InstalledPackage[];
    readonly projects: readonly ProjectSummary[];
  },
  id: string,
  project: ProjectSummary,
  install: PackageInstall,
  requirement: string,
  version?: string,
): void {
  const key = `${install.workspaceEntry?.rootUri ?? ''}\n${install.workspaceEntry?.key ?? ''}`;

  if (done.has(key)) {
    return;
  }

  done.add(key);
  const step = workspaceStep(request, id, install, requirement, version);

  if (typeof step === 'string') {
    plan.skipped.push({ name: id, project: project.name, reason: step });
  } else {
    plan.steps.push(step);
  }
}

function lockExpectation(
  project: ProjectSummary,
  install: PackageInstall,
  name: string,
  to: string,
) {
  return {
    key: install.key,
    kind: changeableKind(install) ?? 'runtime',
    name,
    projectName: project.name,
    projectUri: project.uri,
    version: to,
    ...(install.baseline ? { before: install.baseline } : {}),
    ...(install.target === undefined ? {} : { target: install.target }),
  } satisfies Expectation;
}

/** One step for a lock file, name and move: projects of a workspace share a `Cargo.lock`. */
function lockStepKey(project: ProjectSummary, name: string, from: string, to: string): string {
  return `${project.lock.kind === 'read' ? project.lock.relativePath : project.uri}\n${name}\n${from}\n${to}`;
}

/**
 * Creates `Cargo.lock` for the chosen projects that have none, once for each workspace, since its
 * members share the root's. A project that has one is left alone with the reason: generating over
 * it would move every locked version, which is what Update is for.
 */
export function planCreateLock(request: {
  readonly projects: readonly ProjectSummary[];
  readonly projectUris: readonly string[];
}): Plan {
  const steps: PlannedStep[] = [];
  const skipped: SkippedChange[] = [];
  const done = new Set<string>();

  for (const project of chosenProjects(request.projects, request.projectUris)) {
    if (!project.canCreateLock) {
      skipped.push({
        name: 'Cargo.lock',
        project: project.name,
        reason:
          project.lock.kind === 'read'
            ? `${project.name} already has a Cargo.lock; generating one again would move every locked version.`
            : `${project.name}'s Cargo.lock could not be read, so it is not replaced.`,
      });
      continue;
    }

    const root = project.workspace?.uri ?? project.uri;

    if (done.has(root)) {
      continue;
    }

    done.add(root);
    steps.push({
      change: { type: 'lockfile' },
      created: request.projects
        .filter((other) => (other.workspace?.uri ?? other.uri) === root || other.uri === root)
        .map((other) => ({ projectName: other.name, projectUri: other.uri })),
      expectations: [],
      project,
    });
  }

  return { skipped, steps };
}

/**
 * Writes each crate's target requirement in the projects that declare it differently: one
 * `cargo add name@requirement` for each, in the section the dependency is in. A crate left out whole
 * is named, and so is every install that is held (locked above the target), inherited, in a project
 * that cannot be changed, or otherwise not one `cargo add` can rewrite.
 */
export function planConsolidate(request: {
  readonly ids: readonly string[];
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  readonly projectUris: readonly string[];
}): Plan {
  const steps: PlannedStep[] = [];
  const skipped: SkippedChange[] = [];
  const chosen = chosenProjects(request.projects, request.projectUris);
  const done = new Set<string>();

  for (const id of new Set(request.ids)) {
    const entry = request.packages.find((candidate) => candidate.id === id);
    const consolidation = entry?.consolidation;

    if (
      !consolidation ||
      !chosen.some((project) => installsOf(request.packages, id, project).length > 0)
    ) {
      continue;
    }

    if (consolidation.kind === 'unavailable') {
      skipped.push({ name: id, reason: consolidation.reason });
      continue;
    }

    for (const project of chosen) {
      for (const install of installsOf(request.packages, id, project)) {
        const marked = install.consolidation;
        const kind = changeableKind(install);

        if (!marked) {
          continue;
        }

        if (marked.kind === 'move' && install.workspaceEntry && !project.changeBlockedReason) {
          addWorkspaceStep(
            { skipped, steps },
            done,
            request,
            id,
            project,
            install,
            marked.requirement,
          );
          continue;
        }

        const reason =
          project.changeBlockedReason ??
          (marked.kind === 'hold' ? marked.reason : undefined) ??
          install.requirementBlockedReason ??
          (kind ? undefined : 'It is not in a section Cargo can change.');

        if (reason || marked.kind !== 'move' || !kind) {
          skipped.push({ name: id, project: project.name, reason: reason ?? 'Nothing to move.' });
          continue;
        }

        steps.push({
          change: {
            kind,
            name: id,
            requirement: marked.requirement,
            type: 'require',
            ...placementOf(install, id),
          },
          expectations: [
            {
              key: install.key,
              kind,
              name: id,
              projectName: project.name,
              projectUri: project.uri,
              requirement: marked.requirement,
              ...(install.requirement ? { requirementBefore: install.requirement } : {}),
              ...(install.target === undefined ? {} : { target: install.target }),
            },
          ],
          project,
        });
      }
    }
  }

  return { skipped, steps };
}

export function planInstall(request: {
  readonly id: string;
  /** The section a crate no project declares yet goes in; a declared one stays where it is. */
  readonly kind?: ChangeableKind;
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  readonly projectUris: readonly string[];
  readonly version: string;
}): Plan {
  const steps: PlannedStep[] = [];
  const skipped: SkippedChange[] = [];
  const done = new Set<string>();

  for (const project of chosenProjects(request.projects, request.projectUris)) {
    const declared = installsOf(request.packages, request.id, project);
    // A virtual root has no package for Cargo to change, but its [workspace.dependencies] can be.
    const workspaceOnly =
      declared.length > 0 &&
      declared.every((install) => install.workspaceEntry !== undefined) &&
      project.lock.kind === 'read';

    if (project.changeBlockedReason && !workspaceOnly) {
      skipped.push({
        name: request.id,
        project: project.name,
        reason: project.changeBlockedReason,
      });
      continue;
    }

    if (declared.length === 0) {
      steps.push(addStep(project, request.id, request.version, request.kind ?? 'runtime'));
      continue;
    }

    if (request.kind) {
      skipped.push({
        name: request.id,
        project: project.name,
        reason: `It is already declared in ${project.name}, so it is not moved to another section here. Remove it first.`,
      });
      continue;
    }

    // One section of one table: `cargo add` would not know which of two declarations is meant.
    const places = declared.map((install) => `${install.kind}\n${install.target ?? ''}`);

    if (new Set(places).size !== places.length) {
      skipped.push({
        name: request.id,
        project: project.name,
        reason: `It is declared more than once in the same section of ${project.name}: change it in Cargo.toml.`,
      });
      continue;
    }

    for (const install of declared) {
      const kind = changeableKind(install);
      const lockReaches =
        install.baseline &&
        install.updateRoute === 'lock' &&
        install.updateVersion === request.version;

      if (install.workspaceEntry && !lockReaches) {
        addWorkspaceStep(
          { skipped, steps },
          done,
          request,
          request.id,
          project,
          install,
          request.version,
          request.version,
        );
        continue;
      }

      if (install.requirementBlockedReason || !kind) {
        skipped.push({
          name: request.id,
          project: project.name,
          reason: install.requirementBlockedReason ?? 'It is not in a section Cargo can change.',
        });
      } else if (
        install.baseline &&
        install.updateRoute === 'lock' &&
        install.updateVersion === request.version
      ) {
        // A version the requirement already allows takes the narrowest route to it.
        steps.push(lockStep(project, request.id, install, request.version));
      } else {
        steps.push(addStep(project, request.id, request.version, kind, install));
      }
    }
  }

  return { skipped, steps };
}

function lockStep(
  project: ProjectSummary,
  name: string,
  install: PackageInstall,
  to: string,
): PlannedStep {
  return {
    change: { from: install.baseline ?? '', name, to, type: 'lock' },
    expectations: [lockExpectation(project, install, name, to)],
    project,
  };
}

export function planUninstall(request: {
  readonly id: string;
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  readonly projectUris: readonly string[];
}): Plan {
  const steps: PlannedStep[] = [];
  const skipped: SkippedChange[] = [];

  for (const project of chosenProjects(request.projects, request.projectUris)) {
    const declared = installsOf(request.packages, request.id, project);

    if (declared.length === 0) {
      continue;
    }

    if (project.changeBlockedReason) {
      skipped.push({
        name: request.id,
        project: project.name,
        reason: project.changeBlockedReason,
      });
      continue;
    }

    for (const install of declared) {
      const kind = changeableKind(install);

      if (install.removeBlockedReason || !kind) {
        skipped.push({
          name: request.id,
          project: project.name,
          reason: install.removeBlockedReason ?? 'It is not in a section Cargo can change.',
        });
        continue;
      }

      steps.push({
        change: {
          key: install.key,
          kind,
          type: 'remove',
          ...(install.target === undefined ? {} : { target: install.target }),
        },
        expectations: [
          {
            key: install.key,
            kind,
            name: request.id,
            projectName: project.name,
            projectUri: project.uri,
            removed: true,
            ...(install.requirement ? { requirementBefore: install.requirement } : {}),
            ...(install.target === undefined ? {} : { target: install.target }),
          },
        ],
        project,
      });
    }
  }

  return { skipped, steps };
}

export function planUpdate(request: {
  readonly ids: readonly string[];
  /** Update all: only what a lock change can do. A single row may change its requirement. */
  readonly lockOnly: boolean;
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  readonly projectUris: readonly string[];
}): Plan {
  const steps: { -readonly [Key in keyof PlannedStep]: PlannedStep[Key] }[] = [];
  const skipped: SkippedChange[] = [];
  const lockSteps = new Map<string, Expectation[]>();
  const done = new Set<string>();

  const moveLock = (
    project: ProjectSummary,
    id: string,
    install: PackageInstall,
    to: string,
  ): void => {
    const key = lockStepKey(project, id, install.baseline ?? '', to);
    const expectation = lockExpectation(project, install, id, to);
    const found = lockSteps.get(key);

    if (found) {
      found.push(expectation);
      return;
    }

    const expectations = [expectation];

    lockSteps.set(key, expectations);
    steps.push({ ...lockStep(project, id, install, to), expectations });
  };

  for (const id of new Set(request.ids)) {
    for (const project of chosenProjects(request.projects, request.projectUris)) {
      for (const install of installsOf(request.packages, id, project)) {
        if (!install.updateVersion) {
          continue;
        }

        const leave = (reason: string): void => {
          skipped.push({ name: id, project: project.name, reason });
        };

        if (project.changeBlockedReason) {
          leave(project.changeBlockedReason);
        } else if (!install.baseline) {
          leave('No version is locked, so there is nothing to move from.');
        } else if (install.updateRoute === 'lock') {
          moveLock(project, id, install, install.updateVersion);
        } else if (install.updateRoute === 'requirement' && !request.lockOnly) {
          const kind = changeableKind(install);

          if (install.workspaceEntry) {
            addWorkspaceStep(
              { skipped, steps },
              done,
              request,
              id,
              project,
              install,
              install.updateVersion,
              install.updateVersion,
            );
          } else if (install.requirementBlockedReason || !kind) {
            leave(install.requirementBlockedReason ?? 'It is not in a section Cargo can change.');
          } else {
            steps.push(addStep(project, id, install.updateVersion, kind, install));
          }
        } else if (install.lockUpdateVersion) {
          moveLock(project, id, install, install.lockUpdateVersion);
        } else {
          leave(
            `${install.updateVersion} needs a new requirement, which Update all does not write, and the lock cannot move within the current one.`,
          );
        }
      }
    }
  }

  return { skipped, steps };
}
