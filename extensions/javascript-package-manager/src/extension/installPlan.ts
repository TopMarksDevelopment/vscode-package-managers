import type { DependencyKind, ProjectSummary } from '../shared/model';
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
