/**
 * Writes the locks of `fixtures/workspace`: `uv.lock` by the uv on this machine and `poetry.lock` by
 * its Poetry, resolved offline from the scratch index (`scratchIndex.ts`) served on the port the
 * hand-written manifests name. The manifests are not touched. Run it by hand when a tool changes:
 *
 *   npx tsx extensions/python-package-manager/src/test/support/captureWorkspace.ts
 *
 * The unit tests read the files, so they need neither tool.
 */
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { hardened } from './realTools';
import { scratchIndexHandler } from './scratchIndex';
import { SCRATCH_PACKAGES } from './scratchPackages';

const run = promisify(execFile);

/** The port the manifests name. */
const PORT = 18700;

const UV = ['lock', '--no-build', '--no-python-downloads', '--keyring-provider', 'disabled'];
const POETRY = ['lock', '--no-interaction'];

async function main(): Promise<void> {
  const fixtures = path.join(__dirname, '..', 'fixtures', 'workspace');
  const scratch = mkdtempSync(path.join(tmpdir(), 'python-capture-'));
  const work = path.join(scratch, 'workspace');
  const server = createServer(scratchIndexHandler(SCRATCH_PACKAGES));
  const env = {
    ...hardened(scratch),
    POETRY_KEYRING_ENABLED: 'false',
    POETRY_VIRTUALENVS_CREATE: 'false',
    UV_PYTHON_DOWNLOADS: 'never',
  };

  await new Promise<void>((resolve) => server.listen(PORT, '127.0.0.1', resolve));

  try {
    // The tools run in a copy, so nothing but the lock they write comes back.
    cpSync(fixtures, work, { recursive: true });

    for (const [tool, args, folder, lock] of [
      ['uv', UV, 'uv-workspace', 'uv.lock'],
      ['uv', UV, 'uv-workspace/scripts/standalone', 'uv.lock'],
      ['poetry', POETRY, 'poetry-app', 'poetry.lock'],
      ['poetry', POETRY, 'poetry-legacy', 'poetry.lock'],
    ] as const) {
      rmSync(path.join(work, folder, lock), { force: true });
      // Not the synchronous form: the index is served by this process and has to answer meanwhile.
      await run(tool, args, { cwd: path.join(work, folder), env });
      cpSync(path.join(work, folder, lock), path.join(fixtures, folder, lock));
      console.log(`${folder}/${lock}`);
    }
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(scratch, { force: true, recursive: true });
  }
}

void main();
