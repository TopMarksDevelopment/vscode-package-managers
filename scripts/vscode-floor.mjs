// The oldest VS Code the extensions declare support for: the lowest `engines.vscode` of
// `extensions/*/package.json`, without its range operator. One owner of that decision: CI runs the
// Extension Host suite on it (`npm test -- --code-version "$(node scripts/vscode-floor.mjs)"`), and
// the @types/vscode test reads it from here, so neither can drift from the manifests.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const defaultExtensionsFolder = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'extensions',
);

/**
 * The lowest `engines.vscode` of the extensions in a folder, as `major.minor.patch`. Every range
 * must be exactly `^major.minor.patch`, so a looser one is an error rather than a guess.
 *
 * @param {string} [extensionsFolder]
 * @returns {string}
 */
export function lowestVscodeFloor(extensionsFolder = defaultExtensionsFolder) {
  const floors = readdirSync(extensionsFolder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const manifest = JSON.parse(
        readFileSync(path.join(extensionsFolder, entry.name, 'package.json'), 'utf8'),
      );
      const range = manifest.engines?.vscode;
      const match = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range ?? '');
      if (!match) {
        throw new Error(`${entry.name}: engines.vscode "${range}" is not ^major.minor.patch.`);
      }
      return match.slice(1).map(Number);
    })
    .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);

  if (floors.length === 0) {
    throw new Error('No extension found.');
  }
  return floors[0].join('.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(lowestVscodeFloor());
}
