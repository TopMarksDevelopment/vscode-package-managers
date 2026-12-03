import type {
  DependencySection,
  InstalledPackage,
  PackageInstall,
  ProjectSummary,
} from '../shared/model';
import { isValidVersion } from '../shared/names';
import type { HostedSource } from './projects';
import { declarationKey } from './projects';
import type { PubChange } from './pubCommands';

/**
 * What the pubspec and the lock should say once a step has run, so a different result is noticed
 * and said. One for each declaration the step is meant to change.
 */
export interface Expectation {
  /** The constraint the declaration should have afterwards: `^version`, or as before. */
  readonly constraint?: string;
  /** What the pubspec said before, to notice a change that a failing command made anyway. */
  readonly constraintBefore?: string;
  /** The version the lock should hold afterwards, when one is aimed at. */
  readonly locked?: string;
  readonly lockedBefore?: string;
  readonly name: string;
  readonly projectName: string;
  readonly projectUri: string;
  readonly removed?: true;
  readonly section: DependencySection;
  /** The repository the declaration names, which a change must keep; absent for a new one. */
  readonly source?: HostedSource;
}

export interface PlannedStep {
  readonly change: PubChange;
  readonly expectations: readonly Expectation[];
  /** Run with Flutter's own Dart and `FLUTTER_ROOT` (decision D2). */
  readonly flutter: boolean;
  /** Where pub runs: the project the step is for. */
  readonly project: Pick<ProjectSummary, 'name' | 'relativePath' | 'uri'>;
  /** Other members of its workspace, which share the lock the step moves. */
  readonly sharedWith: readonly string[];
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

/** What a plan is made from: the host's own reading of the workspace. */
export interface PlanContext {
  /** The repository each hosted declaration names, by `declarationKey`. */
  readonly hostedSources: ReadonlyMap<string, HostedSource>;
  readonly packages: readonly InstalledPackage[];
  /** With `changeBlockedReason` set where nothing in a project can be changed. */
  readonly projects: readonly ProjectSummary[];
}

type Mutable<T> = { -readonly [Key in keyof T]: T[Key] };

const SECTION_NAMES: Readonly<Record<DependencySection, string>> = {
  dependencies: 'dependencies',
  dev_dependencies: 'dev_dependencies',
};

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

/** The other members of a project's workspace, which share its lock. */
function membersBeside(project: ProjectSummary, projects: readonly ProjectSummary[]): string[] {
  const root = project.workspace?.uri;

  return root === undefined
    ? []
    : projects
        .filter(
          (other) => other.uri !== project.uri && (other.workspace?.uri ?? other.uri) === root,
        )
        .map((other) => other.name);
}

/** The steps of one request. A lock move of one package is one command per lock. */
class Steps {
  public readonly skipped: SkippedChange[] = [];
  public readonly steps: Mutable<PlannedStep>[] = [];
  private readonly upgrades = new Map<string, Expectation[]>();

  public constructor(private readonly context: PlanContext) {}

  public leave(name: string, project: ProjectSummary | undefined, reason: string): void {
    this.skipped.push({ name, reason, ...(project ? { project: project.name } : {}) });
  }

  /** The repository a declaration names, or why it is not known. */
  public sourceOf(
    project: ProjectSummary,
    install: PackageInstall,
    name: string,
  ): HostedSource | undefined {
    return this.context.hostedSources.get(declarationKey(project.uri, install.section, name));
  }

  /**
   * Writes `^version` with `pub add`, in the section given, at the repository the declaration names.
   * A declared one whose repository is not known, or is one pub would refuse, is left: without its
   * descriptor `pub add` would move it to the default repository (seen with Dart 3.14.1).
   */
  public add(
    project: ProjectSummary,
    name: string,
    version: string,
    section: DependencySection,
    existing?: PackageInstall,
  ): void {
    const source = existing ? this.sourceOf(project, existing, name) : { kind: 'default' as const };

    if (source === undefined || source.kind === 'refused') {
      this.leave(
        name,
        project,
        source === undefined
          ? 'The repository it comes from is not known, so it is not changed from here.'
          : `Its hosted address is one pub would refuse (${source.reason}).`,
      );
      return;
    }

    this.steps.push({
      change: {
        name,
        section,
        type: 'add',
        version,
        ...(source.kind === 'url' ? { hostedUrl: source.url } : {}),
      },
      expectations: [
        {
          constraint: `^${version}`,
          name,
          projectName: project.name,
          projectUri: project.uri,
          section,
          source,
          ...(existing?.constraint === undefined ? {} : { constraintBefore: existing.constraint }),
          ...(existing?.locked === undefined ? {} : { lockedBefore: existing.locked }),
        },
      ],
      flutter: project.flutter,
      project: placeOf(project),
      sharedWith: membersBeside(project, this.context.projects),
    });
  }

  /**
   * Moves the lock with `pub upgrade name`, which writes only the lock: once for each lock, which
   * the members of a workspace share. Refused while the lock does not match the pubspecs, because
   * `upgrade` would also apply every pending edit.
   */
  public upgrade(
    project: ProjectSummary,
    name: string,
    install: PackageInstall,
    version: string,
  ): void {
    if (project.lockStale !== undefined) {
      this.leave(name, project, project.lockStale);
      return;
    }

    if (install.locked === undefined) {
      this.leave(name, project, 'No version is locked, so there is no lock to move.');
      return;
    }

    const lock = project.workspace?.uri ?? project.uri;
    const key = `${lock}\n${name}\n${version}`;
    const expectation: Expectation = {
      locked: version,
      lockedBefore: install.locked,
      name,
      projectName: project.name,
      projectUri: project.uri,
      section: install.section,
      ...(install.constraint === undefined
        ? {}
        : { constraint: install.constraint, constraintBefore: install.constraint }),
    };
    const known = this.upgrades.get(key);

    if (known) {
      known.push(expectation);
      return;
    }

    const expectations = [expectation];

    this.upgrades.set(key, expectations);
    this.steps.push({
      change: { name, type: 'upgrade' },
      expectations,
      flutter: project.flutter,
      project: placeOf(project),
      sharedWith: membersBeside(project, this.context.projects),
    });
  }

  public plan(): Plan {
    return { skipped: this.skipped, steps: this.steps };
  }
}

const placeOf = (project: ProjectSummary): PlannedStep['project'] => ({
  name: project.name,
  relativePath: project.relativePath,
  uri: project.uri,
});

/**
 * Sets one package to `^version` in each project chosen. Where a project does not declare it, it is
 * added to `dependencies`, or `dev_dependencies` when asked, at the default repository. Where it
 * does, its declaration is rewritten in its own section and at its own repository; a package is
 * never moved to the other section, which `pub add` would do (seen with Dart 3.14.1).
 */
export function planInstall(
  context: PlanContext,
  request: {
    readonly dev?: boolean;
    readonly id: string;
    readonly projectUris: readonly string[];
    readonly version: string;
  },
): Plan {
  const steps = new Steps(context);
  const { id, version } = request;

  if (!isValidVersion(version)) {
    steps.leave(id, undefined, 'That is not a version pub accepts.');
    return steps.plan();
  }

  for (const project of chosenProjects(context.projects, request.projectUris)) {
    const declared = installsOf(context.packages, id, project);
    const [install] = declared;
    const reason =
      project.changeBlockedReason ??
      install?.changeBlockedReason ??
      (install && request.dev && install.section !== 'dev_dependencies'
        ? `It is already declared in ${SECTION_NAMES[install.section]} of ${project.name}, and is not moved to dev_dependencies here.`
        : undefined) ??
      (install?.constraint === `^${version}`
        ? `${project.name} already asks for ^${version}.`
        : undefined);

    if (reason !== undefined) {
      steps.leave(id, project, reason);
    } else if (install) {
      steps.add(project, id, version, install.section, install);
    } else {
      steps.add(project, id, version, request.dev ? 'dev_dependencies' : 'dependencies');
    }
  }

  return steps.plan();
}

/** Removes one package from each project chosen that declares it, with `pub remove name`. */
export function planUninstall(
  context: PlanContext,
  request: { readonly id: string; readonly projectUris: readonly string[] },
): Plan {
  const steps = new Steps(context);
  const { id } = request;

  for (const project of chosenProjects(context.projects, request.projectUris)) {
    const [install] = installsOf(context.packages, id, project);

    if (!install) {
      continue;
    }

    const reason = project.changeBlockedReason ?? install.changeBlockedReason;

    if (reason !== undefined) {
      steps.leave(id, project, reason);
      continue;
    }

    steps.steps.push({
      change: { name: id, type: 'remove' },
      expectations: [
        {
          name: id,
          projectName: project.name,
          projectUri: project.uri,
          removed: true,
          section: install.section,
          ...(install.constraint === undefined ? {} : { constraintBefore: install.constraint }),
        },
      ],
      flutter: project.flutter,
      project: placeOf(project),
      sharedWith: membersBeside(project, context.projects),
    });
  }

  return steps.plan();
}

/**
 * Moves each chosen declaration that has an update. One the constraint allows moves in the lock
 * alone. One past the constraint gets `^version` from its own Update only: Update all (`lockOnly`)
 * moves only within the constraint (the owner's decision), so it moves such a row's lock as far as
 * its constraint allows, or leaves it with the reason.
 */
export function planUpdate(
  context: PlanContext,
  request: {
    readonly ids: readonly string[];
    readonly lockOnly: boolean;
    readonly projectUris: readonly string[];
  },
): Plan {
  const steps = new Steps(context);

  for (const id of new Set(request.ids)) {
    for (const project of chosenProjects(context.projects, request.projectUris)) {
      for (const install of installsOf(context.packages, id, project)) {
        const to = install.updateVersion;

        if (to === undefined) {
          continue;
        }

        const blocked = project.changeBlockedReason ?? install.changeBlockedReason;
        const within =
          install.updateRoute === 'within'
            ? to
            : install.updateRoute === 'past'
              ? install.lockUpdateVersion
              : undefined;

        if (blocked !== undefined) {
          steps.leave(id, project, blocked);
        } else if (!isValidVersion(to) || (within !== undefined && !isValidVersion(within))) {
          steps.leave(id, project, 'Its update is not a version pub accepts.');
        } else if (install.updateRoute === 'past' && !request.lockOnly) {
          steps.add(project, id, to, install.section, install);
        } else if (within !== undefined) {
          steps.upgrade(project, id, install, within);
        } else if (install.updateRoute === 'past') {
          steps.leave(
            id,
            project,
            `${to} is outside ${install.constraint ?? 'its constraint'}, and Update all moves only within the constraint: use its own Update to write ^${to}.`,
          );
        } else {
          steps.leave(
            id,
            project,
            install.updateNote ?? `${to} could not be compared with its constraint, so it is left.`,
          );
        }
      }
    }
  }

  return steps.plan();
}

/**
 * Brings each chosen package to the version the host marked, in the projects it marked to move:
 * through the lock, or by raising the constraint to `^version`. A package left out whole is named,
 * and so is every install that is held.
 */
export function planConsolidate(
  context: PlanContext,
  request: { readonly ids: readonly string[]; readonly projectUris: readonly string[] },
): Plan {
  const steps = new Steps(context);
  const chosen = chosenProjects(context.projects, request.projectUris);

  for (const id of new Set(request.ids)) {
    const entry = context.packages.find((candidate) => candidate.id === id);

    if (!entry?.consolidation) {
      continue;
    }

    if (entry.consolidation.kind === 'unavailable') {
      steps.leave(id, undefined, entry.consolidation.reason);
      continue;
    }

    for (const project of chosen) {
      for (const install of installsOf(context.packages, id, project)) {
        const marked = install.consolidation;
        const blocked = project.changeBlockedReason ?? install.changeBlockedReason;

        if (!marked) {
          continue;
        }

        if (marked.kind === 'hold' || blocked !== undefined) {
          steps.leave(id, project, marked.kind === 'hold' ? marked.reason : (blocked ?? ''));
        } else if (!isValidVersion(marked.version)) {
          steps.leave(id, project, 'The version is not one pub accepts.');
        } else if (marked.via === 'upgrade') {
          steps.upgrade(project, id, install, marked.version);
        } else {
          steps.add(project, id, marked.version, install.section, install);
        }
      }
    }
  }

  return steps.plan();
}
