import * as vscode from 'vscode';

import type { ProjectFileSystem } from './projectContext';
import type { ProjectDiscoveryResult } from './projectSummaries';
import { summarizeProjects } from './projectSummaries';
import { workspaceFileSystem } from './workspaceFileSystem';

export type { ProjectDiscoveryResult } from './projectSummaries';

const PROJECT_GLOB = '**/*.{csproj,fsproj,vbproj}';
const EXCLUDED_FOLDERS_GLOB = '**/{.git,node_modules,bin,obj}/**';

export async function discoverProjects(
  fileSystem: ProjectFileSystem = workspaceFileSystem,
): Promise<ProjectDiscoveryResult> {
  const projectUris = await vscode.workspace.findFiles(PROJECT_GLOB, EXCLUDED_FOLDERS_GLOB);
  return summarizeProjects(
    projectUris.map((uri) => uri.toString()),
    fileSystem,
  );
}
