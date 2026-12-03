import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { userCargoHome } from '../extension/cargoHome';

/**
 * `$CARGO_HOME` is the one place whose configuration is the user's own, so a relative one (read in
 * whichever folder the host runs in) or one inside a workspace folder would make the repository's
 * `.cargo/config.toml` the user's, and send it a token once trusted. Only an absolute `CARGO_HOME`
 * outside every workspace folder counts; otherwise the default place does.
 */
describe('userCargoHome', () => {
  let root!: string;
  let workspace!: string;
  let outside!: string;
  let fallback!: string;

  before(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'cargo-home-'));
    workspace = path.join(root, 'ws');
    outside = path.join(root, 'elsewhere', 'cargo');
    fallback = path.join(root, 'home', '.cargo');
    await mkdir(path.join(workspace, '.cargo'), { recursive: true });
    await mkdir(outside, { recursive: true });
  });

  after(async () => {
    await rm(root, { force: true, recursive: true });
  });

  it('is an absolute CARGO_HOME outside every workspace folder', async () => {
    assert.equal(await userCargoHome(outside, fallback, [workspace]), outside);
  });

  it('is CARGO_HOME when there is no workspace folder, and the default place when it is unset', async () => {
    assert.equal(await userCargoHome(outside, fallback, []), outside);
    assert.equal(await userCargoHome(undefined, fallback, [workspace]), fallback);
    assert.equal(await userCargoHome('', fallback, [workspace]), fallback);
    assert.equal(await userCargoHome(undefined, undefined, [workspace]), undefined);
  });

  it('ignores a relative CARGO_HOME, which would be read in the folder the host runs in', async () => {
    assert.equal(await userCargoHome('.cargo', fallback, [workspace]), fallback);
    assert.equal(await userCargoHome('ws/.cargo', fallback, []), fallback);
  });

  it('ignores a CARGO_HOME inside a workspace folder, existing or not', async () => {
    assert.equal(
      await userCargoHome(path.join(workspace, '.cargo'), fallback, [workspace]),
      fallback,
    );
    assert.equal(await userCargoHome(workspace, fallback, [workspace]), fallback);
    assert.equal(
      await userCargoHome(path.join(workspace, 'not', 'made'), fallback, [workspace]),
      fallback,
    );
  });

  it('ignores a CARGO_HOME that reaches a workspace folder through a link', async () => {
    const link = path.join(root, 'elsewhere', 'link-to-ws');
    await symlink(path.join(workspace, '.cargo'), link, 'junction');

    assert.equal(await userCargoHome(link, fallback, [workspace]), fallback);
  });

  it('ignores a CARGO_HOME inside a workspace folder that sits behind a link', async () => {
    const linked = path.join(root, 'linked-ws');
    await symlink(workspace, linked, 'junction');

    assert.equal(await userCargoHome(path.join(workspace, '.cargo'), fallback, [linked]), fallback);
  });
});
