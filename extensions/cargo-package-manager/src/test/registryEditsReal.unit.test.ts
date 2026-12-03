import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { json, serve } from '../../../../src/family/test/support/localServer';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { findOnPath, isExecutableFile } from '../../../../src/family/extension/executable';
import { parseCargoVersion } from '../extension/cargoExecutable';
import { addRegistry, registryIndexValue, removeRegistry } from '../extension/registryEdits';
import { ScratchCargo } from './support/scratchRegistry';

function realCargo(): string | undefined {
  try {
    const version = parseCargoVersion(execFileSync('cargo', ['--version'], { encoding: 'utf8' }));

    return version && version.major === 1 && version.minor >= 68 ? version.text : undefined;
  } catch {
    return undefined;
  }
}

const CARGO_PATH =
  findOnPath('cargo', {
    workspaceFolders: [],
    environment: process.env,
    isFile: isExecutableFile,
    platform: process.platform,
    windowsExtensions: ['.exe'],
  }) ?? '';

/**
 * The registry the editor writes is one the Cargo on this machine reads: a sparse index served on
 * this machine, so nothing leaves it, and a `local-registry` in place of crates.io, as the other
 * real-Cargo tests have. Skips without a Cargo.
 */
(realCargo() ? describe : describe.skip)(
  'adding and removing a registry, against a real Cargo',
  () => {
    let scratch: ScratchCargo;
    let server: LocalServer;
    const never = (): boolean => false;

    beforeEach(async () => {
      server = await serve((request, response) => {
        if (request.url === '/index/config.json') {
          json(response, { api: server.origin, dl: `${server.origin}/dl` });
        } else if (request.url === '/index/in/te/internal') {
          response.writeHead(200);
          response.end(
            `${JSON.stringify({ cksum: 'a'.repeat(64), deps: [], features: {}, name: 'internal', vers: '1.0.0', yanked: false })}\n`,
          );
        } else {
          response.writeHead(404);
          response.end();
        }
      });
      scratch = new ScratchCargo({});
      scratch.write({
        'Cargo.lock': 'version = 4\n\n[[package]]\nname = "a"\nversion = "0.1.0"\n',
        'Cargo.toml':
          '[package]\nname = "a"\nversion = "0.1.0"\nedition = "2021"\n[dependencies]\n',
        'src/lib.rs': '',
      });
    });

    afterEach(async () => {
      scratch.dispose();
      await server.close();
    });

    it('is read by Cargo once added, and the file is as it was once removed', async () => {
      const config = path.join(scratch.work, '.cargo', 'config.toml');
      const before = readFileSync(config, 'utf8');
      const index = registryIndexValue(`${server.origin}/index`);
      const options = { hasUnsavedChanges: never, workspaceFolders: [scratch.work] };
      const run = scratch.runner(false);

      assert.ok('value' in index);
      await addRegistry({ ...options, folder: scratch.work, name: 'corp', value: index.value });
      assert.ok(readFileSync(config, 'utf8').startsWith(before), 'what was there is kept');

      const added = await run(
        { args: ['add', '--registry', 'corp', '--', 'internal@1.0.0'], command: CARGO_PATH },
        scratch.work,
      );
      assert.equal(added.code, 0, added.output);
      assert.match(
        readFileSync(path.join(scratch.work, 'Cargo.toml'), 'utf8'),
        /registry = "corp"/u,
      );

      const removed = await run(
        { args: ['remove', '--', 'internal'], command: CARGO_PATH },
        scratch.work,
      );
      assert.equal(removed.code, 0, removed.output);
      await removeRegistry({ ...options, location: config, name: 'corp' });
      assert.equal(readFileSync(config, 'utf8'), before);

      const again = await run(
        { args: ['add', '--registry', 'corp', '--', 'internal@1.0.0'], command: CARGO_PATH },
        scratch.work,
      );
      assert.notEqual(again.code, 0, 'Cargo no longer knows the registry');
    });
  },
);
