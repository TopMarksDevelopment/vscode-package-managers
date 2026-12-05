import type { DependencyKind, InstalledPackage, ProjectSummary } from '../shared/model';
import type { InstallSection } from '../shared/messages';
import type { PackageChange } from './commands';

export interface PlannedChange {
  readonly change: PackageChange;
  readonly project: ProjectSummary;
}

export interface SkippedInstall {
  readonly project: ProjectSummary;
  readonly reason: string;
}

/**
 * What installing a package into the chosen projects will run. A project that declares the package
 * keeps its section, since the package manager would otherwise move it; a section chosen by the user
 * applies only to a project that does not declare it yet, and a project that does is left out and
 * said so. The webview already offers it only for those, but the host does not rely on that.
 */
export function planInstall(request: {
  readonly id: string;
  readonly kind?: InstallSection | undefined;
  readonly projects: readonly ProjectSummary[];
  readonly version: string;
}): { readonly plan: PlannedChange[]; readonly skipped: SkippedInstall[] } {
  const plan: PlannedChange[] = [];
  const skipped: SkippedInstall[] = [];

  for (const project of request.projects) {
    const declared = project.packages.find((entry) => entry.name === request.id);

    if (declared && request.kind) {
      skipped.push({
        project,
        reason: `${request.id} is already declared in ${project.name}, so it is not moved to another section here. Remove it first.`,
      });
      continue;
    }

    const kind: Exclude<DependencyKind, 'peer'> =
      declared && declared.kind !== 'peer' ? declared.kind : (request.kind ?? 'runtime');
    plan.push({
      change: { kind, name: request.id, type: 'add', version: request.version },
      project,
    });
  }

  return { plan, skipped };
}

/**
 * What updating the named packages runs, in the chosen projects only. The webview's project picker
 * narrows what it lists, so a bulk action names the projects it was shown; an install in any other
 * project is left as it is, however the package is named.
 */
export function planUpdates(request: {
  readonly ids: readonly string[];
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
}): PlannedChange[] {
  return chosenInstalls(request).flatMap(({ install, name, project }) =>
    install.updateVersion && install.kind !== 'peer'
      ? [
          {
            change: { kind: install.kind, name, type: 'add', version: install.updateVersion },
            project,
          },
        ]
      : [],
  );
}

/**
 * What consolidating the named packages runs, in the chosen projects only: each is moved to the
 * version the package is consolidated on across the workspace, as the Consolidate tab shows it.
 */
export function planConsolidation(request: {
  readonly ids: readonly string[];
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
}): PlannedChange[] {
  return chosenInstalls(request).flatMap(({ install, name, project, target }) =>
    target &&
    install.kind !== 'peer' &&
    !install.updateBlockedReason &&
    install.declaredVersion !== target
      ? [{ change: { kind: install.kind, name, type: 'add', version: target }, project }]
      : [],
  );
}

function chosenInstalls(request: {
  readonly ids: readonly string[];
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
}) {
  return request.packages
    .filter((entry) => request.ids.includes(entry.id))
    .flatMap((entry) =>
      entry.installs.flatMap((install) => {
        const project = request.projects.find((candidate) => candidate.uri === install.projectUri);
        return project
          ? [{ install, name: entry.id, project, target: entry.consolidationVersion }]
          : [];
      }),
    );
}
