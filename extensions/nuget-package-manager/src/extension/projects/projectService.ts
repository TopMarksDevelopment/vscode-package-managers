import { MAX_PROJECTS } from '../../../../../src/family/extension/projectCap';
import { findWorkspaceFiles } from '../../../../../src/family/extension/workspaceSearch';
import type { ProjectFileSystem } from './projectContext';
import type { ProjectDiscoveryResult } from './projectSummaries';
import { summarizeProjects } from './projectSummaries';
import { workspaceFileSystem } from './workspaceFileSystem';

export type { ProjectDiscoveryResult } from './projectSummaries';

const PROJECT_GLOB = '**/*.{csproj,fsproj,vbproj}';
/** Build output, which holds copies of project files and restored packages. */
const EXCLUDED = ['bin', 'obj'];

export async function discoverProjects(
  fileSystem: ProjectFileSystem = workspaceFileSystem,
): Promise<ProjectDiscoveryResult> {
  // One more than is read, so a repository with too many is noticed rather than cut silently.
  const projectUris = await findWorkspaceFiles(PROJECT_GLOB, {
    excludedFolders: EXCLUDED,
    maxResults: MAX_PROJECTS + 1,
  });
  return summarizeProjects(
    projectUris.map((uri) => uri.toString()),
    fileSystem,
  );
}
