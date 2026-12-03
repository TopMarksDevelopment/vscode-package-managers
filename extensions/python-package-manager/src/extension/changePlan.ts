import type {
  DependencySection,
  InstalledPackage,
  PackageInstall,
  ProjectSummary,
  Tool,
} from '../shared/model';
import { isValidSectionName, isValidVersion, sameSection } from '../shared/names';
import type { ToolChange } from './toolCommands';
import { requirementAllows } from './updates';

/**
 * What `pyproject.toml` and the lock should say once a step has run, so a different result is
 * noticed and said. One for each declaration the step is meant to change.
 */
export interface Expectation {
  /** The locked version before the step, when there was one. */
  readonly before?: string;
  /** The normalised name, which is what a declaration and a lock entry are found by. */
  readonly id: string;
  /** The declaration should be an exact pin of this version afterwards. */
  readonly pin?: string;
  readonly projectName: string;
  readonly projectUri: string;
  readonly removed?: true;
  /** What the file said before, to notice a change that a failing command made anyway. */
  readonly requirementBefore?: string;
  readonly section: DependencySection;
  /** The version the lock should hold. */
  readonly version?: string;
}

export interface PlannedStep {
  readonly change: ToolChange;
  /** The projects that should read a lock once a lock file step has run. */
  readonly created?: readonly { readonly projectName: string; readonly projectUri: string }[];
  readonly expectations: readonly Expectation[];
  /** Where the tool runs: the first project the step is for. */
  readonly project: Pick<ProjectSummary, 'name' | 'relativePath' | 'uri'>;
  readonly tool: Tool;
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

const LOCK_NAMES = { poetry: 'poetry.lock', uv: 'uv.lock' } as const;

type Mutable<T> = { -readonly [Key in keyof T]: T[Key] };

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

const placeOf = (project: ProjectSummary): PlannedStep['project'] => ({
  name: project.name,
  relativePath: project.relativePath,
  uri: project.uri,
});

const describeSection = (section: DependencySection): string =>
  section.kind === 'runtime'
    ? 'the dependencies'
    : `the ${section.kind === 'group' ? 'group' : 'extra'} ${section.name ?? ''}`;

/** A section whose name can be an argument; a runtime one has none. */
function namedSafely(section: DependencySection): boolean {
  return section.kind === 'runtime'
    ? section.name === undefined
    : section.name !== undefined && isValidSectionName(section.name);
}

const UNNAMEABLE = 'The name of its group or extra is not one this view passes to a command.';

/**
 * The steps of one request. A lock is shared by every member of a uv workspace, so a move of one
 * package to one version in one lock is one command, whichever projects asked for it.
 */
class Steps {
  public readonly skipped: SkippedChange[] = [];
  public readonly steps: Mutable<PlannedStep>[] = [];
  private readonly lockMoves = new Map<string, Expectation[]>();

  public leave(name: string, project: ProjectSummary | undefined, reason: string): void {
    this.skipped.push({ name, reason, ...(project ? { project: project.name } : {}) });
  }

  /** Declares a package as an exact pin, new or over the pin that is there. */
  public add(
    project: ProjectSummary,
    tool: Tool,
    name: string,
    id: string,
    version: string,
    section: DependencySection,
    existing?: PackageInstall,
  ): void {
    this.steps.push({
      change: { name, section, type: 'add', version },
      expectations: [
        {
          id,
          pin: version,
          projectName: project.name,
          projectUri: project.uri,
          section,
          version,
          ...(existing?.baseline === undefined ? {} : { before: existing.baseline }),
          ...(existing?.requirement === undefined
            ? {}
            : { requirementBefore: existing.requirement }),
        },
      ],
      project: placeOf(project),
      tool,
    });
  }

  /** Moves the locked version within what the declaration allows. */
  public lock(
    project: ProjectSummary,
    tool: Tool,
    id: string,
    install: PackageInstall,
    version: string,
  ): void {
    const key = `${project.lock.kind === 'read' ? project.lock.relativePath : project.uri}\n${id}\n${version}`;
    const expectation: Expectation = {
      id,
      projectName: project.name,
      projectUri: project.uri,
      section: install.section,
      version,
      ...(install.baseline === undefined ? {} : { before: install.baseline }),
      ...(install.requirement === undefined ? {} : { requirementBefore: install.requirement }),
    };
    const known = this.lockMoves.get(key);

    if (known) {
      known.push(expectation);
      return;
    }

    const expectations = [expectation];

    this.lockMoves.set(key, expectations);
    this.steps.push({
      change: { name: id, type: 'lock', version },
      expectations,
      project: placeOf(project),
      tool,
    });
  }

  public plan(): Plan {
    return { skipped: this.skipped, steps: this.steps };
  }
}

/**
 * Why Poetry cannot be asked for this version of a declaration that is not a pin, or undefined. Its
 * `update` takes no version: it moves the lock to the highest the requirement allows, so only that
 * one version can be asked for.
 */
function poetryCannotLock(install: PackageInstall, version: string): string | undefined {
  const reachable =
    install.updateRoute === 'lock' ? install.updateVersion : install.lockUpdateVersion;

  return reachable === version
    ? undefined
    : `Poetry cannot be told which version to lock: its update moves to the highest ${install.requirement ?? 'the requirement'} allows${reachable ? `, which is ${reachable}` : ''}. Change the requirement in pyproject.toml to take ${version}.`;
}

/**
 * Brings one declaration that is not a pin to a version: through the lock when the requirement
 * allows it, and not at all when it does not, because a range is never rewritten from here (writing
 * one means choosing its other end). Returns why it is left, or undefined once a step is planned.
 */
function moveWithinRequirement(
  steps: Steps,
  project: ProjectSummary,
  tool: Tool,
  id: string,
  install: PackageInstall,
  version: string,
): string | undefined {
  const allowed = requirementAllows(
    install.requirement === undefined
      ? undefined
      : { syntax: install.syntax, text: install.requirement },
    version,
  );

  if (allowed === undefined) {
    return `${version} could not be compared with ${install.requirement ?? 'the requirement'}, so it is left as it is: change it in pyproject.toml.`;
  }

  if (!allowed) {
    return `The requirement ${install.requirement ?? ''} does not allow ${version}, and a range is never rewritten from here: change it in pyproject.toml.`;
  }

  const refused = tool === 'poetry' ? poetryCannotLock(install, version) : undefined;

  if (refused === undefined) {
    steps.lock(project, tool, id, install, version);
  }

  return refused;
}

/** Two declarations of one name in one table: neither tool can be told which one is meant. */
function declaredTwice(declared: readonly PackageInstall[]): boolean {
  return declared.some((install, index) =>
    declared.slice(index + 1).some((other) => sameSection(install.section, other.section)),
  );
}

const TWICE =
  'It is declared more than once in the same table, and a command cannot say which is meant: change it in pyproject.toml.';

/**
 * Sets one package to one version in each project chosen. Where a project does not declare it, it is
 * added as an exact pin, in the project's dependencies or in a group or an extra the project already
 * has. Where it does, a pin is replaced by a pin, and a range is kept: the lock moves within it, or
 * the project is left alone with the reason.
 */
export function planInstall(request: {
  readonly id: string;
  /** How the user or the index spells it, which is what a new declaration is written with. */
  readonly name?: string;
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  readonly projectUris: readonly string[];
  /** Where a project that does not declare it yet gets it; absent means its dependencies. */
  readonly section?: DependencySection;
  readonly version: string;
}): Plan {
  const steps = new Steps();
  const { id, version } = request;
  const name = request.name ?? id;

  for (const project of chosenProjects(request.projects, request.projectUris)) {
    if (project.changeBlockedReason !== undefined || project.tool === undefined) {
      steps.leave(
        id,
        project,
        project.changeBlockedReason ?? 'It shows no tool to change it with.',
      );
      continue;
    }

    const { tool } = project;
    const declared = installsOf(request.packages, id, project);

    if (declared.length === 0) {
      const wanted = request.section ?? { kind: 'runtime' };
      // The section is one the host listed for this project, never one a message made up.
      const section =
        wanted.kind === 'runtime'
          ? wanted
          : project.sections.find((candidate) => sameSection(candidate, wanted));

      if (!section || !namedSafely(section)) {
        steps.leave(id, project, `${project.name} has no ${describeSection(wanted).slice(4)}.`);
      } else {
        steps.add(project, tool, name, id, version, section);
      }

      continue;
    }

    if (request.section) {
      steps.leave(
        id,
        project,
        `It is already declared in ${project.name}, so it is not added to another table here.`,
      );
      continue;
    }

    if (declaredTwice(declared)) {
      steps.leave(id, project, TWICE);
      continue;
    }

    for (const install of declared) {
      const reason =
        install.requirementBlockedReason ??
        (namedSafely(install.section) ? undefined : UNNAMEABLE) ??
        (install.baseline === version
          ? `${project.name} already has ${version} in ${describeSection(install.section)}.`
          : undefined);

      if (reason !== undefined) {
        steps.leave(id, project, reason);
      } else if (install.pinned) {
        steps.add(project, tool, name, id, version, install.section, install);
      } else {
        const left = moveWithinRequirement(steps, project, tool, id, install, version);

        if (left !== undefined) {
          steps.leave(id, project, left);
        }
      }
    }
  }

  return steps.plan();
}

/**
 * Removes one package's declarations from each project chosen: one command for each table that
 * declares it, since either tool removes every entry of a name from the table it is pointed at.
 */
export function planUninstall(request: {
  readonly id: string;
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  readonly projectUris: readonly string[];
}): Plan {
  const steps = new Steps();
  const { id } = request;

  for (const project of chosenProjects(request.projects, request.projectUris)) {
    const declared = installsOf(request.packages, id, project);

    if (declared.length === 0) {
      continue;
    }

    if (project.changeBlockedReason !== undefined || project.tool === undefined) {
      steps.leave(
        id,
        project,
        project.changeBlockedReason ?? 'It shows no tool to change it with.',
      );
      continue;
    }

    const done: DependencySection[] = [];

    for (const install of declared) {
      const reason =
        install.removeBlockedReason ?? (namedSafely(install.section) ? undefined : UNNAMEABLE);

      if (reason !== undefined) {
        steps.leave(id, project, reason);
      } else if (!done.some((section) => sameSection(section, install.section))) {
        done.push(install.section);
        steps.steps.push({
          change: { name: id, section: install.section, type: 'remove' },
          expectations: [
            {
              id,
              projectName: project.name,
              projectUri: project.uri,
              removed: true,
              section: install.section,
              ...(install.requirement === undefined
                ? {}
                : { requirementBefore: install.requirement }),
            },
          ],
          project: placeOf(project),
          tool: project.tool,
        });
      }
    }
  }

  return steps.plan();
}

/**
 * Moves each chosen declaration that has an update. One the requirement allows moves in the lock
 * alone. A pin is replaced by a pin of the new version, from its own row only: Update all
 * (`lockOnly`) writes no requirement. One outside a range is never written: the lock moves as far as
 * the range allows, or the declaration is left with the reason.
 */
export function planUpdate(request: {
  readonly ids: readonly string[];
  readonly lockOnly: boolean;
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  readonly projectUris: readonly string[];
}): Plan {
  const steps = new Steps();

  for (const id of new Set(request.ids)) {
    for (const project of chosenProjects(request.projects, request.projectUris)) {
      for (const install of installsOf(request.packages, id, project)) {
        const to = install.updateVersion;

        if (to === undefined) {
          continue;
        }

        const leave = (reason: string): void => {
          steps.leave(id, project, reason);
        };

        if (project.changeBlockedReason !== undefined || project.tool === undefined) {
          leave(project.changeBlockedReason ?? 'It shows no tool to change it with.');
        } else if (!isValidVersion(to)) {
          leave(`${to.slice(0, 64)} is not a version this view passes to a command.`);
        } else if (install.updateRoute === 'lock') {
          steps.lock(project, project.tool, id, install, to);
        } else if (install.updateRoute === 'pin') {
          if (request.lockOnly) {
            leave(
              `It is pinned to ${install.baseline ?? 'one version'}, and Update all writes no requirement: use its own Update to pin ${to}.`,
            );
          } else if (
            install.requirementBlockedReason !== undefined ||
            !namedSafely(install.section)
          ) {
            leave(install.requirementBlockedReason ?? UNNAMEABLE);
          } else if (declaredTwice(installsOf(request.packages, id, project))) {
            leave(TWICE);
          } else {
            steps.add(project, project.tool, id, id, to, install.section, install);
          }
        } else if (
          install.updateRoute === 'outside' &&
          install.lockUpdateVersion !== undefined &&
          isValidVersion(install.lockUpdateVersion)
        ) {
          steps.lock(project, project.tool, id, install, install.lockUpdateVersion);
        } else if (install.updateRoute === 'outside') {
          leave(
            `${to} is outside ${install.requirement ?? 'the requirement'}, and a range is never rewritten from here: change it in pyproject.toml.`,
          );
        } else {
          leave(
            install.updateNote ??
              `${to} could not be compared with the requirement, so it is left as it is.`,
          );
        }
      }
    }
  }

  return steps.plan();
}

/**
 * Creates the lock of each chosen project that has none, once for each uv workspace, whose members
 * share the root's. A project that has one is left alone with the reason: locking over it could
 * move every version in it, which is what Update is for.
 */
export function planCreateLock(request: {
  readonly projects: readonly ProjectSummary[];
  readonly projectUris: readonly string[];
}): Plan {
  const steps = new Steps();
  const done = new Set<string>();

  for (const project of chosenProjects(request.projects, request.projectUris)) {
    const lock = project.tool ? LOCK_NAMES[project.tool] : 'a lock';

    if (!project.canCreateLock || project.tool === undefined) {
      steps.leave(
        lock,
        project,
        project.lock.kind === 'read'
          ? `${project.name} already has a lock (${project.lock.relativePath}), which is never replaced from here.`
          : project.lock.kind === 'unread'
            ? `${project.lock.relativePath} could not be read, and is never replaced from here.`
            : (project.changeBlockedReason ?? `${project.name} shows no tool that keeps a lock.`),
      );
      continue;
    }

    const root = project.workspace?.uri ?? project.uri;

    if (done.has(root)) {
      continue;
    }

    done.add(root);
    steps.steps.push({
      change: { type: 'lockfile' },
      created: request.projects
        .filter((other) => (other.workspace?.uri ?? other.uri) === root)
        .map((other) => ({ projectName: other.name, projectUri: other.uri })),
      expectations: [],
      project: placeOf(project),
      tool: project.tool,
    });
  }

  return steps.plan();
}

/**
 * Brings each chosen package to the version the host marked, in the projects it marked to move: a
 * pin becomes a pin of that version, and a range keeps its text while the lock moves within it. A
 * package left out whole is named, and so is every declaration that is held.
 */
export function planConsolidate(request: {
  readonly ids: readonly string[];
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  readonly projectUris: readonly string[];
}): Plan {
  const steps = new Steps();
  const chosen = chosenProjects(request.projects, request.projectUris);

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
      steps.leave(id, undefined, consolidation.reason);
      continue;
    }

    for (const project of chosen) {
      const declared = installsOf(request.packages, id, project);

      for (const install of declared) {
        const marked = install.consolidation;

        if (!marked) {
          continue;
        }

        const reason =
          project.changeBlockedReason ??
          (marked.kind === 'hold' ? marked.reason : undefined) ??
          (namedSafely(install.section) ? undefined : UNNAMEABLE) ??
          (marked.kind === 'move' && !isValidVersion(marked.version)
            ? 'The version is not one this view passes to a command.'
            : undefined) ??
          (install.pinned
            ? (install.requirementBlockedReason ?? (declaredTwice(declared) ? TWICE : undefined))
            : undefined);

        if (reason !== undefined || marked.kind !== 'move' || project.tool === undefined) {
          steps.leave(id, project, reason ?? 'It shows no tool to change it with.');
        } else if (install.pinned) {
          steps.add(project, project.tool, id, id, marked.version, install.section, install);
        } else {
          steps.lock(project, project.tool, id, install, marked.version);
        }
      }
    }
  }

  return steps.plan();
}
