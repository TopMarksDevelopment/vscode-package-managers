import path from 'node:path';

import type { WorkspaceFiles } from '../../extension/projects';
import type { ProjectSummary } from '../../shared/model';

/** An in-memory workspace with POSIX paths and `/repo` as the only workspace folder. */
export function workspace(files: Record<string, string>): WorkspaceFiles {
  return {
    directoriesToRoot(location) {
      const directories: string[] = [];

      for (let current = path.posix.dirname(location); ; current = path.posix.dirname(current)) {
        directories.push(current);

        if (current === '/repo') {
          return directories;
        }
      }
    },
    displayPath: (location) => location.replace('/repo/', ''),
    exists: (location) => Promise.resolve(location in files),
    findManifests: () => Promise.resolve([]),
    hasUnsavedChanges: () => false,
    join: (directory, name) => path.posix.join(directory, name),
    name: (location) => path.posix.basename(location),
    readEditableText: (location) => Promise.resolve(files[location]),
    readText: (location) => Promise.resolve(files[location]),
    workspaceFolders: () => ['/repo'],
    writeRefusal: () => Promise.resolve(undefined),
    writeText: (location, text) => {
      files[location] = text;
      return Promise.resolve();
    },
  };
}

export const appProject: ProjectSummary = {
  manager: 'npm',
  managerSource: 'default',
  name: 'app',
  packages: [],
  relativePath: 'package.json',
  uri: '/repo/package.json',
};
