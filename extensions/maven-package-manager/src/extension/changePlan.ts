import { formatCount } from '../../../../src/family/text';
import type { InstalledPackage, PackageInstall, ProjectSummary } from '../shared/model';
import { parseCoordinate } from '../shared/coordinates';
import type { AffectedProject, ChangeIndex, VersionTarget } from './placement';
import { installKey } from './placement';
import type { PomEdit } from './pomEdit';
import { managementKey } from './pomModel';

/**
 * What a request comes to, from a fresh read of the workspace: the edits of each POM, what the
 * POMs should say afterwards, and what is left and why. Maven has no command for any of this and
 * no lockfile, so a change is these edits and nothing else: no tool runs after them.
 */

/** One declaration as the read-back finds it again: lines move when a dependency is added. */
export interface InstallIdentity {
  readonly classifier?: string;
  readonly id: string;
  readonly profile?: string;
  readonly projectName: string;
  readonly projectUri: string;
  readonly type?: string;
}

export type Expectation =
  | (InstallIdentity & { readonly kind: 'version'; readonly version: string })
  | (InstallIdentity & { readonly kind: 'added'; readonly version: string })
  | (InstallIdentity & { readonly kind: 'removed' });

export interface PlannedEdit {
  /** Every project whose version the edit changes. */
  readonly affects: readonly AffectedProject[];
  /** Phrased: "the property guava.version in pom.xml". */
  readonly description: string;
  readonly edit: PomEdit;
}

/** The edits of one POM, written together; the text they were planned from, to notice a change. */
export interface PlannedStep {
  readonly before: string;
  readonly displayPath: string;
  readonly edits: readonly PlannedEdit[];
  readonly location: string;
}

export interface SkippedChange {
  readonly name: string;
  readonly project?: string;
  readonly reason: string;
}

export interface Plan {
  readonly expectations: readonly Expectation[];
  /**
   * The edits that change more than one project, or one that was not chosen (a property or a
   * parent's entry other modules share), which are confirmed first, naming each.
   */
  readonly shared: readonly PlannedEdit[];
  readonly skipped: readonly SkippedChange[];
  readonly steps: readonly PlannedStep[];
}

export interface PlanInput {
  readonly changes: ChangeIndex;
  readonly displayPath: (location: string) => string;
  /**
   * Whether the artifact is held in the project. Update and Consolidate leave a held declaration
   * as it is, and any edit that would also set one: a property or a parent's management can serve
   * declarations of other projects and other artifacts. Install and Remove ignore holds.
   */
  readonly isHeld?: (projectUri: string, id: string) => boolean;
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
}

/** One declaration to move to a version. */
interface Move {
  readonly id: string;
  readonly install: PackageInstall;
  readonly version: string;
}

function identity(id: string, install: PackageInstall): InstallIdentity {
  return {
    id,
    projectName: install.projectName,
    projectUri: install.projectUri,
    ...(install.classifier === undefined ? {} : { classifier: install.classifier }),
    ...(install.profile === undefined ? {} : { profile: install.profile }),
    ...(install.type === undefined ? {} : { type: install.type }),
  };
}

function chosen(input: PlanInput, projectUris: readonly string[]): ProjectSummary[] {
  const wanted = new Set(projectUris);
  return input.projects.filter((project) => wanted.has(project.uri));
}

function installsIn(input: PlanInput, id: string, projectUri: string): PackageInstall[] {
  return (
    input.packages
      .find((entry) => entry.id === id)
      ?.installs.filter((install) => install.projectUri === projectUri) ?? []
  );
}

/** The project's own declaration of the artifact as a plain jar, which Install changes. */
function isPlainDeclaration(install: PackageInstall): boolean {
  return !install.profile && install.type === undefined && install.classifier === undefined;
}

/**
 * The edits for a set of moves: one per place a version is set, however many declarations share
 * it. Two moves of one place to different versions are both left, since either would undo the
 * other. Every declaration the edit sets is expected at the new version afterwards.
 */
function planMoves(
  input: PlanInput,
  moves: readonly Move[],
  asked: ReadonlySet<string>,
  parts: PlanParts = emptyParts(),
): Plan {
  const byTarget = new Map<string, { readonly moves: Move[]; readonly target: VersionTarget }>();
  const held = heldTargets(input);

  for (const move of moves) {
    const target = input.changes.versions.get(installKey(move.id, move.install));

    if (input.isHeld?.(move.install.projectUri, move.id)) {
      parts.skipped.push({
        name: move.id,
        project: move.install.projectName,
        reason: 'It is held.',
      });
      continue;
    }

    const holding = target && held.get(target.key);

    if (holding) {
      parts.skipped.push({
        name: move.id,
        project: move.install.projectName,
        reason: `${capitalise(target.description)} also sets ${holding.id}, which is held in ${holding.projectName}, so it is left as it is.`,
      });
      continue;
    }

    if (!target) {
      parts.skipped.push({
        name: move.id,
        project: move.install.projectName,
        reason: move.install.changeBlockedReason ?? 'Where its version is set is not known.',
      });
      continue;
    }

    const entry = byTarget.get(target.key) ?? { moves: [], target };
    entry.moves.push(move);
    byTarget.set(target.key, entry);
  }

  for (const { moves: together, target } of byTarget.values()) {
    const versions = [...new Set(together.map((move) => move.version))];

    if (versions.length > 1) {
      parts.skipped.push({
        name: together[0]?.id ?? '',
        reason: `${capitalise(target.description)} would have to be both ${versions.join(' and ')}, so it is left as it is.`,
      });
      continue;
    }

    const version = versions[0] as string;
    const edit: PomEdit =
      target.kind === 'property'
        ? { kind: 'setProperty', name: target.name, value: version }
        : { dependency: target.dependency, kind: 'setVersion', value: version };

    parts.edits.push({
      edit: { affects: target.affects, description: target.description, edit },
      location: target.location,
    });

    // Every declaration this one place sets, wherever it is, is expected at the new version.
    for (const entry of input.packages) {
      for (const install of entry.installs) {
        if (input.changes.versions.get(installKey(entry.id, install))?.key === target.key) {
          parts.expectations.push({ ...identity(entry.id, install), kind: 'version', version });
        }
      }
    }
  }

  return finish(input, parts, asked);
}

/**
 * Each edit that would change a held declaration, found over every declaration of the input (not
 * only those asked to move), with the first held one it changes. A declaration is changed by every
 * edit in `touchedKeys`: its own place, and also a property in a compound version or the property a
 * BOM is imported at, which no change of its own makes but another declaration's can.
 */
function heldTargets(
  input: PlanInput,
): Map<string, { readonly id: string; readonly projectName: string }> {
  const held = new Map<string, { readonly id: string; readonly projectName: string }>();
  const isHeld = input.isHeld;

  if (!isHeld) {
    return held;
  }

  for (const entry of input.packages) {
    for (const install of entry.installs) {
      if (!isHeld(install.projectUri, entry.id)) {
        continue;
      }

      for (const key of placesOf(input.changes, entry.id, install)) {
        if (!held.has(key)) {
          held.set(key, { id: entry.id, projectName: install.projectName });
        }
      }
    }
  }

  return held;
}

/** Every edit that would change the declaration's version, its own place among them. */
function placesOf(changes: ChangeIndex, id: string, install: PackageInstall): string[] {
  const key = installKey(id, install);
  const target = changes.versions.get(key);
  return [...new Set([...(target ? [target.key] : []), ...(changes.touches.get(key) ?? [])])];
}

/**
 * What a change could write for the declaration, for marking holds: every edit that would change
 * its version (`placesOf`), which other declarations may share, or the declaration alone.
 */
export function versionPlaceKeys(
  changes: ChangeIndex,
  id: string,
  install: PackageInstall,
): string[] {
  const places = placesOf(changes, id, install);
  return places.length > 0
    ? places.map((place) => `place\u0000${place}`)
    : [`own\u0000${install.projectUri}\u0000${id}`];
}

function ignoringHolds(input: PlanInput): PlanInput {
  const { isHeld: _held, ...rest } = input;
  return rest;
}

interface PlanParts {
  readonly edits: { readonly edit: PlannedEdit; readonly location: string }[];
  readonly expectations: Expectation[];
  readonly skipped: SkippedChange[];
}

function emptyParts(): PlanParts {
  return { edits: [], expectations: [], skipped: [] };
}

/** One step per POM, in the order the view lists them, with the text each was read with. */
function finish(input: PlanInput, parts: PlanParts, asked: ReadonlySet<string>): Plan {
  const steps = new Map<string, PlannedEdit[]>();

  for (const { edit, location } of parts.edits) {
    steps.set(location, [...(steps.get(location) ?? []), edit]);
  }

  const planned: PlannedStep[] = [];

  for (const [location, edits] of steps) {
    const before = input.changes.texts.get(location);

    if (before === undefined) {
      parts.skipped.push({
        name: input.displayPath(location),
        reason: 'It was not read, so it is not changed.',
      });
      continue;
    }

    planned.push({ before, displayPath: input.displayPath(location), edits, location });
  }

  planned.sort((left, right) => left.displayPath.localeCompare(right.displayPath));

  return {
    expectations: parts.expectations,
    shared: planned
      .flatMap((step) => step.edits)
      .filter(
        (edit) =>
          edit.affects.length > 1 || edit.affects.some((project) => !asked.has(project.projectUri)),
      ),
    skipped: parts.skipped,
    steps: planned,
  };
}

function capitalise(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/**
 * Install sets the artifact to a version in each chosen project: where the project declares it (or
 * inherits it), the version is changed where it is set; where it does not, a `<dependency>` is
 * added to its own `<dependencies>`, without a version when its management already gives that one.
 */
export function planInstall(
  input: PlanInput,
  request: {
    readonly id: string;
    readonly projectUris: readonly string[];
    readonly version: string;
  },
): Plan {
  const coordinate = parseCoordinate(request.id);
  const parts = emptyParts();
  const moves: Move[] = [];

  if (!coordinate) {
    return {
      expectations: [],
      shared: [],
      skipped: [{ name: request.id, reason: 'It is not an artifact.' }],
      steps: [],
    };
  }

  for (const project of chosen(input, request.projectUris)) {
    const existing = installsIn(input, request.id, project.uri).filter(isPlainDeclaration);

    if (existing.length > 0) {
      for (const install of existing) {
        if (install.version === request.version) {
          parts.skipped.push({
            name: request.id,
            project: project.name,
            reason: `It is already ${request.version}.`,
          });
        } else {
          moves.push({ id: request.id, install, version: request.version });
        }
      }

      continue;
    }

    const edits = input.changes.projects.get(project.uri);

    if (!edits || project.problem) {
      parts.skipped.push({
        name: request.id,
        project: project.name,
        reason: project.problem ?? 'Its pom.xml could not be read.',
      });
      continue;
    }

    const managed = edits.managed.get(
      managementKey(coordinate.groupId, coordinate.artifactId, 'jar', undefined),
    )?.version?.value;
    const edit: PomEdit = {
      artifactId: coordinate.artifactId,
      groupId: coordinate.groupId,
      kind: 'addDependency',
      ...(managed === request.version ? {} : { version: request.version }),
    };

    parts.edits.push({
      edit: {
        affects: [{ projectName: project.name, projectUri: project.uri }],
        description: `${request.id} in ${input.displayPath(edits.location)}`,
        edit,
      },
      location: edits.location,
    });
    parts.expectations.push({
      id: request.id,
      kind: 'added',
      projectName: project.name,
      projectUri: project.uri,
      version: request.version,
    });
  }

  // An explicit version is not held back (see `PlanInput.isHeld`).
  return planMoves(ignoringHolds(input), moves, new Set(request.projectUris), parts);
}

/** Uninstall removes each chosen project's own declarations; an inherited one is left, with where. */
export function planUninstall(
  input: PlanInput,
  request: { readonly id: string; readonly projectUris: readonly string[] },
): Plan {
  const parts = emptyParts();

  for (const project of chosen(input, request.projectUris)) {
    const installs = installsIn(input, request.id, project.uri);

    for (const install of installs) {
      const target = input.changes.removals.get(installKey(request.id, install));

      if (!target) {
        parts.skipped.push({
          name: request.id,
          project: project.name,
          reason: install.removeBlockedReason ?? 'It is not declared in this project.',
        });
        continue;
      }

      parts.edits.push({
        edit: {
          affects: [{ projectName: project.name, projectUri: project.uri }],
          description: `${request.id} in ${input.displayPath(target.location)}`,
          edit: { dependency: target.dependency, kind: 'removeDependency' },
        },
        location: target.location,
      });
      parts.expectations.push({ ...identity(request.id, install), kind: 'removed' });
    }
  }

  return finish(input, parts, new Set(request.projectUris));
}

/** Update moves each chosen declaration that has an update to it, where its version is set. */
export function planUpdate(
  input: PlanInput,
  request: { readonly ids: readonly string[]; readonly projectUris: readonly string[] },
): Plan {
  const projects = new Set(request.projectUris);
  const ids = new Set(request.ids);
  const moves = input.packages
    .filter((entry) => ids.has(entry.id))
    .flatMap((entry) =>
      entry.installs.flatMap((install) =>
        install.updateVersion && projects.has(install.projectUri)
          ? [{ id: entry.id, install, version: install.updateVersion }]
          : [],
      ),
    );

  return planMoves(input, moves, projects);
}

/**
 * Consolidate brings every chosen declaration of an artifact to the version the host chose for it
 * (the highest of those in use, within one flavour), where each version is set.
 */
export function planConsolidate(
  input: PlanInput,
  request: { readonly ids: readonly string[]; readonly projectUris: readonly string[] },
): Plan {
  const projects = new Set(request.projectUris);
  const parts = emptyParts();
  const moves: Move[] = [];

  for (const id of new Set(request.ids)) {
    const entry = input.packages.find((candidate) => candidate.id === id);
    const consolidation = entry?.consolidation;

    if (!entry || consolidation?.kind !== 'needed') {
      parts.skipped.push({
        name: id,
        reason:
          consolidation?.kind === 'unavailable'
            ? consolidation.reason
            : 'It is used at one version only.',
      });
      continue;
    }

    for (const install of entry.installs) {
      if (projects.has(install.projectUri) && install.version !== consolidation.version) {
        moves.push({ id, install, version: consolidation.version });
      }
    }
  }

  return planMoves(input, moves, projects, parts);
}

/** The confirmation of edits other projects share, naming each project and each place. */
export function describeShared(plan: Plan): string {
  return plan.shared
    .map((edit) => {
      const names = edit.affects.map((project) => project.projectName);

      return `${capitalise(edit.description)} sets the version in ${formatCount(names.length, 'project')}: ${names.join(', ')}.`;
    })
    .join(' ');
}
