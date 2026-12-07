import { PROJECT_SEARCH_LIMIT } from '../../../../../src/family/extension/projectCap';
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
  const projectUris = await findWorkspaceFiles(PROJECT_GLOB, {
    excludedFolders: EXCLUDED,
    maxResults: PROJECT_SEARCH_LIMIT,
  });
  return summarizeProjects(
    projectUris.map((uri) => uri.toString()),
    fileSystem,
  );
}
