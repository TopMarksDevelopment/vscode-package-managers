import type { InstalledPackage, ProjectSummary } from '../shared/model';
import { isValidModulePath, isValidVersion } from '../shared/names';
import { installBlockReason, removeBlockReason } from './changeGuards';
import type { GoChange } from './goCommands';
import { compareVersions } from './versions';

/**
 * Whether a step sets the requirement to the version named (Install, which is the user's choice of
 * it, higher or lower) or only raises it (Update and Consolidate). A step that only raises is not
 * run once an earlier step has taken the requirement to that version or past it: `go get` to a lower
 * version is a downgrade, which can take other modules down with it.
 */
export type Direction = 'raise' | 'set';

export interface PlannedStep {
  readonly change: GoChange;
  readonly direction: Direction;
  readonly project: Pick<ProjectSummary, 'name' | 'relativePath' | 'uri'>;
}

/** What was left alone, and why: a project is named, so is the module when more than one is changed. */
export interface SkippedChange {
  readonly name: string;
  readonly project?: string;
  readonly reason: string;
}

export interface Plan {
  readonly skipped: readonly SkippedChange[];
  readonly steps: readonly PlannedStep[];
}

const GONE = 'It is no longer in the workspace.';

type Selection = { readonly project: ProjectSummary } | { readonly skip: SkippedChange };

/** The projects a message named, as the host lists them now; one it no longer lists is left, said. */
function select(
  projects: readonly ProjectSummary[],
  projectUris: readonly string[],
  name: string,
): Selection[] {
  return [...new Set(projectUris)].map((uri) => {
    const project = projects.find((candidate) => candidate.uri === uri);

    return project ? { project } : { skip: { name, reason: GONE } };
  });
}

function stepOf(
  project: ProjectSummary,
  change: GoChange,
  direction: Direction = 'set',
): PlannedStep {
  return {
    change,
    direction,
    project: { name: project.name, relativePath: project.relativePath, uri: project.uri },
  };
}

/** Why a held requirement is left: the user's hold, here or on a member of its workspace. */
function heldText(held: 'here' | 'shared'): string {
  return held === 'here'
    ? 'It is held, so it is left as it is.'
    : 'It is held in another module of its go.work, whose build list it shares, so it is left as it is.';
}

function leave(project: ProjectSummary, name: string, reason: string): SkippedChange {
  return { name, project: project.name, reason };
}

/**
 * Sets one module to one version in each project chosen. A project that is on it already, that
 * excludes it, or that the guards refuse is left alone with the reason.
 */
export function planInstall(input: {
  readonly id: string;
  readonly projectUris: readonly string[];
  readonly projects: readonly ProjectSummary[];
  readonly version: string;
}): Plan {
  const { id, version } = input;

  if (!isValidModulePath(id) || !isValidVersion(version)) {
    return {
      skipped: [{ name: id.slice(0, 64), reason: 'That is not a module and version Go can take.' }],
      steps: [],
    };
  }

  const steps: PlannedStep[] = [];
  const skipped: SkippedChange[] = [];

  for (const chosen of select(input.projects, input.projectUris, id)) {
    if ('skip' in chosen) {
      skipped.push(chosen.skip);
      continue;
    }

    const { project } = chosen;
    const reference = project.packages.find((item) => item.path === id);
    const blocked = installBlockReason(project, reference);

    if (blocked !== undefined) {
      skipped.push(leave(project, id, blocked));
    } else if (reference?.baseline === version) {
      skipped.push(leave(project, id, `${project.name} already requires ${version}.`));
    } else if (reference?.excluded?.includes(version)) {
      skipped.push(
        leave(project, id, `${project.name} excludes ${version}, so Go would refuse it.`),
      );
    } else {
      steps.push(stepOf(project, { path: id, type: 'get', version }));
    }
  }

  return { skipped, steps };
}

/** Removes one module's requirement from each project chosen that has it directly. */
export function planUninstall(input: {
  readonly id: string;
  readonly projectUris: readonly string[];
  readonly projects: readonly ProjectSummary[];
}): Plan {
  const { id } = input;

  if (!isValidModulePath(id)) {
    return {
      skipped: [{ name: id.slice(0, 64), reason: 'That is not a module path Go can take.' }],
      steps: [],
    };
  }

  const steps: PlannedStep[] = [];
  const skipped: SkippedChange[] = [];

  for (const chosen of select(input.projects, input.projectUris, id)) {
    if ('skip' in chosen) {
      skipped.push(chosen.skip);
      continue;
    }

    const { project } = chosen;
    const reference = project.packages.find((item) => item.path === id);

    if (!reference) {
      skipped.push(leave(project, id, `${project.name} does not require ${id} directly.`));
      continue;
    }

    const blocked = removeBlockReason(project, reference);

    if (blocked === undefined) {
      steps.push(stepOf(project, { path: id, type: 'drop' }));
    } else {
      skipped.push(leave(project, id, blocked));
    }
  }

  return { skipped, steps };
}

/**
 * Raises each chosen requirement that has an update to it, one `go get` each. An update the guards
 * refuse, or that needs a newer Go than the one found, is left alone with the reason. With
 * `leavePinned` (Update all) a requirement pinned to a commit is left alone too: it is updated from
 * its own row.
 */
export function planUpdate(input: {
  readonly ids: readonly string[];
  readonly leavePinned?: boolean;
  readonly packages: readonly InstalledPackage[];
  readonly projectUris: readonly string[];
  readonly projects: readonly ProjectSummary[];
}): Plan {
  const wanted = new Set(input.projectUris);
  const steps: PlannedStep[] = [];
  const skipped: SkippedChange[] = [];

  for (const id of new Set(input.ids)) {
    const entry = input.packages.find((candidate) => candidate.id === id);

    if (!entry || !isValidModulePath(id)) {
      skipped.push({ name: id.slice(0, 64), reason: 'It is no longer required here.' });
      continue;
    }

    for (const install of entry.installs) {
      const project = wanted.has(install.projectUri)
        ? input.projects.find((candidate) => candidate.uri === install.projectUri)
        : undefined;

      if (!project || !install.updateVersion) {
        continue;
      }

      const blocked = install.changeBlockedReason ?? install.updateBlockedReason;

      if (install.held) {
        skipped.push(leave(project, id, heldText(install.held)));
      } else if (blocked !== undefined) {
        skipped.push(leave(project, id, blocked));
      } else if (input.leavePinned && install.pseudo) {
        skipped.push(
          leave(
            project,
            id,
            `${project.name} is pinned to a commit, which Update all leaves as it is; use its own Update to move it to ${install.updateVersion}.`,
          ),
        );
      } else if (!isValidVersion(install.updateVersion)) {
        skipped.push(leave(project, id, `${install.updateVersion} is not a version Go can take.`));
      } else {
        steps.push(
          stepOf(project, { path: id, type: 'get', version: install.updateVersion }, 'raise'),
        );
      }
    }
  }

  return { skipped, steps };
}

/**
 * Creates the hashes of a project that has requirements and none: one `go mod download all`, which
 * in a workspace writes the workspace's `go.work.sum` for every member at once, so one project of a
 * `go.work` is enough. Never over a file that exists.
 */
export function planCreateLock(input: {
  readonly projectUris: readonly string[];
  readonly projects: readonly ProjectSummary[];
}): Plan {
  const steps: PlannedStep[] = [];
  const skipped: SkippedChange[] = [];
  const covered = new Set<string>();

  for (const chosen of select(input.projects, input.projectUris, 'go.sum')) {
    if ('skip' in chosen) {
      skipped.push(chosen.skip);
      continue;
    }

    const { project } = chosen;
    const reason = project.vendored
      ? 'It has a vendor/modules.txt, so the hashes are not needed to build it.'
      : project.lock.kind !== 'none'
        ? `${project.name} already has a go.sum${project.lock.kind === 'read' ? '' : ', which could not be read, and is never replaced'}.`
        : project.canCreateLock
          ? undefined
          : `${project.name} has no requirements, so there is nothing to record.`;

    if (reason !== undefined) {
      skipped.push(leave(project, 'go.sum', reason));
      continue;
    }

    const root = project.workspace?.uri ?? project.uri;

    if (!covered.has(root)) {
      covered.add(root);
      steps.push(stepOf(project, { type: 'sum' }));
    }
  }

  return { skipped, steps };
}

/**
 * Brings each chosen module to the highest version any project records, in the projects the host
 * marked to move. A module that is left out, and a project that is held or refused, is named.
 */
export function planConsolidate(input: {
  readonly ids: readonly string[];
  readonly packages: readonly InstalledPackage[];
  readonly projectUris: readonly string[];
  readonly projects: readonly ProjectSummary[];
}): Plan {
  const wanted = new Set(input.projectUris);
  const steps: PlannedStep[] = [];
  const skipped: SkippedChange[] = [];

  for (const id of new Set(input.ids)) {
    const entry = input.packages.find((candidate) => candidate.id === id);

    if (!entry || !isValidModulePath(id)) {
      skipped.push({ name: id.slice(0, 64), reason: 'It is no longer required here.' });
      continue;
    }

    if (entry.consolidation?.kind !== 'needed') {
      skipped.push({
        name: id,
        reason:
          entry.consolidation?.kind === 'unavailable'
            ? entry.consolidation.reason
            : 'Every project already requires the same version.',
      });
      continue;
    }

    for (const install of entry.installs) {
      const project = wanted.has(install.projectUri)
        ? input.projects.find((candidate) => candidate.uri === install.projectUri)
        : undefined;
      const mark = install.consolidation;

      if (!project || !mark) {
        continue;
      }

      if (install.held) {
        skipped.push(leave(project, id, heldText(install.held)));
      } else if (mark.kind === 'hold') {
        skipped.push(leave(project, id, mark.reason));
      } else if (install.changeBlockedReason !== undefined) {
        skipped.push(leave(project, id, install.changeBlockedReason));
      } else if (
        !isValidVersion(mark.version) ||
        compareVersions(mark.version, install.baseline) <= 0
      ) {
        skipped.push(leave(project, id, `${mark.version} is not above ${install.baseline}.`));
      } else {
        steps.push(stepOf(project, { path: id, type: 'get', version: mark.version }, 'raise'));
      }
    }
  }

  return { skipped, steps };
}
