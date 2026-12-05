// Prints the oldest VS Code the extensions declare support for: the lowest `engines.vscode` of
// `extensions/*/package.json`, without its range operator. CI runs the Extension Host suite on it
// (`npm test -- --code-version "$(node scripts/vscode-floor.mjs)"`), so the version tested cannot
// drift from the one the manifests promise.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const extensionsFolder = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'extensions',
);

const floors = readdirSync(extensionsFolder, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => {
    const manifest = JSON.parse(
      readFileSync(path.join(extensionsFolder, entry.name, 'package.json'), 'utf8'),
    );
    const range = manifest.engines?.vscode;
    const match = /^\^?(\d+)\.(\d+)\.(\d+)$/.exec(range ?? '');
    if (!match) {
      throw new Error(`${entry.name}: engines.vscode "${range}" is not ^major.minor.patch.`);
    }
    return match.slice(1).map(Number);
  })
  .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);

if (floors.length === 0) {
  throw new Error('No extension found.');
}
console.log(floors[0].join('.'));
