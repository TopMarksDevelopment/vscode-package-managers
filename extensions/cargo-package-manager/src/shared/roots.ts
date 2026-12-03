import type { ProjectSummary } from './model';

/**
 * A Cargo workspace root or a lone package: where a workspace's `.cargo` folder and `Cargo.lock`
 * are. A root that is also a package is its own workspace (discovery gives it itself as one), so
 * "has no workspace" alone would miss it.
 */
export function isWorkspaceRoot(project: Pick<ProjectSummary, 'uri' | 'workspace'>): boolean {
  return project.workspace === undefined || project.workspace.uri === project.uri;
}
