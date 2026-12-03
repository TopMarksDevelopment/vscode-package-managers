import { statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

import type { UserFiles } from './userConfiguration';

/** The user's own Composer files, which sit outside every workspace and so are read with Node. */
export const vscodeUserFiles: UserFiles = {
  isDirectory(path) {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  },

  async readFile(path) {
    try {
      return await readFile(path, 'utf8');
    } catch {
      return undefined;
    }
  },
};
