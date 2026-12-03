import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { writeRefusal } from '../../../../../src/family/extension/fileWrites';
import type { ProjectFileSystem } from '../../extension/projects/projectContext';
import { startProjectWrites } from '../../extension/projects/projectWrites';
import { decodeText } from '../../extension/projects/textEncoding';

/**
 * The project file system on disk, as the extension host has it but with paths for locations: the
 * real reader's decoding and the real writer, so encodings, links and rollback are exercised for
 * real. `dirty` stands for files an editor holds unsaved.
 */
export function diskFileSystem(
  workspaceFolder: string,
  dirty: ReadonlySet<string> = new Set(),
): ProjectFileSystem {
  return {
    displayPath: (location) => path.relative(workspaceFolder, location).split(path.sep).join('/'),
    hasUnsavedChanges: (location) => dirty.has(location),
    join: (directory, name) => path.join(directory, name),
    parentDirectory: (location) =>
      path.dirname(location) === location ? undefined : path.dirname(location),
    async readText(location) {
      try {
        return decodeText(await readFile(location));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return undefined;
        }

        throw error;
      }
    },
    startWrites: () => startProjectWrites((location) => location),
    writeRefusal: (location) =>
      writeRefusal(location, [workspaceFolder], (fsPath) => dirty.has(fsPath)),
  };
}
