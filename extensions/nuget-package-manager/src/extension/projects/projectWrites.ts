import { readFile } from 'node:fs/promises';

import { FileTransaction } from '../../../../../src/family/extension/fileWrites';
import type { ProjectWrites } from './projectContext';
import { encodeText } from './textEncoding';

/**
 * A package change's writes on disk, through the family writer (a temporary file and a rename for
 * each, and every file put back when one fails), with each file written in the encoding it had: a
 * UTF-16 project file stays UTF-16, and a byte-order mark is kept because the reader keeps it in
 * the text.
 */
export function startProjectWrites(fsPathOf: (location: string) => string): ProjectWrites {
  const transaction = new FileTransaction();

  return {
    async write(location, text) {
      const fsPath = fsPathOf(location);
      const existing = await readFile(fsPath).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return undefined;
        }

        throw error;
      });
      await transaction.write(fsPath, encodeText(text, existing));
    },

    restore: () => transaction.restore(),
  };
}
