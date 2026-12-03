import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

import { createVSIX } from '@vscode/vsce';

import { isPreRelease, vsixName } from './release-plan.mjs';

// Each extension is packaged on its own so it can be installed, versioned and published alone.
// vsce looks for a licence beside the manifest, so the one repository licence is copied in for
// the duration of the packaging step rather than being committed once per extension.
const output = path.resolve('dist');
mkdirSync(output, { recursive: true });

for (const name of readdirSync('extensions')) {
  const directory = path.resolve('extensions', name);
  const manifest = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
  const licence = path.join(directory, 'LICENSE');

  // The README sits in a subfolder, so vsce cannot guess where its relative links lead.
  const repository = manifest.repository.url.replace(/.git$/u, '');
  const base = `${repository}/blob/HEAD/${manifest.repository.directory}`;

  copyFileSync('LICENSE', licence);

  try {
    await createVSIX({
      baseContentUrl: base,
      baseImagesUrl: `${repository}/raw/HEAD/${manifest.repository.directory}`,
      cwd: directory,
      packagePath: path.join(output, vsixName(manifest.name, manifest.version)),
      // `vsce publish --pre-release --packagePath` refuses a file that was not packaged as one, and
      // the Marketplace reads the channel from the manifest, so the file says its own channel.
      preRelease: isPreRelease(manifest.name, manifest.version),
    });
  } finally {
    rmSync(licence, { force: true });
  }
}
