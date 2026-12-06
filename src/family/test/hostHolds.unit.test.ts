import assert from 'node:assert/strict';

import { HoldStore } from '../extension/holds';
import { ManagerHolds } from '../extension/hostHolds';
import { STALE_PROJECT } from '../extension/knownProjects';
import { memoryHoldStorage } from './support/holdStorage';

const A = 'file:///ws/a/Cargo.toml';
const B = 'file:///ws/b/Cargo.toml';
const SOLO = 'file:///solo/Cargo.toml';

interface Install {
  readonly held?: 'here' | 'shared';
  readonly projectName: string;
  readonly projectUri: string;
  readonly version: string;
}

function harness(withVersions = true) {
  let packages: { id: string; installs: Install[] }[] = [
    {
      id: 'serde',
      installs: [
        { projectName: 'a', projectUri: A, version: '1.0.0' },
        { projectName: 'b', projectUri: B, version: '1.0.0' },
        { projectName: 'solo', projectUri: SOLO, version: '1.0.0' },
      ],
    },
  ];
  const said: { readonly kind: string; readonly message: string }[] = [];
  const holds = new ManagerHolds(new HoldStore(memoryHoldStorage(), (name) => name), {
    log: (message) => said.push({ kind: 'log', message }),
    packages: () => packages,
    projects: () => [{ uri: A }, { uri: B }, { uri: SOLO }],
    shareGroup: () => (uri) => (uri.startsWith('file:///ws/') ? 'ws' : uri),
    showError: (message) => said.push({ kind: 'error', message }),
    showWarning: (message) => said.push({ kind: 'warning', message }),
    ...(withVersions ? { versionOf: (install: Install) => install.version } : {}),
  });
  const moveTo = (version: string): void => {
    packages = packages.map((entry) => ({
      ...entry,
      installs: entry.installs.map((install) => ({ ...install, version })),
    }));
  };

  return { holds, moveTo, said };
}

describe('ManagerHolds', () => {
  it('holds through set, marks with the share group, and leaves held installs out of a plan', async () => {
    const { holds, said } = harness();
    await holds.set({ held: true, id: 'serde', projectUris: [A] });

    assert.deepEqual(said, []);
    assert.deepEqual(
      holds.marked()[0]?.installs.map((install) => install.held ?? false),
      ['here', 'shared', false],
    );
    assert.deepEqual(
      holds.changeable()[0]?.installs.map((install) => install.projectName),
      ['solo'],
    );
  });

  it('refuses a project the host does not know', async () => {
    const { holds, said } = harness();
    await holds.set({ held: true, id: 'serde', projectUris: ['file:///gone/Cargo.toml'] });

    assert.deepEqual(said, [{ kind: 'error', message: STALE_PROJECT }]);
  });

  it('warns, in a notification and the output, when a run moved a held package', async () => {
    const { holds, moveTo, said } = harness();
    await holds.set({ held: true, id: 'serde', projectUris: [SOLO] });
    const done = holds.watch();
    moveTo('1.1.0');
    done();

    assert.deepEqual(
      said.map((entry) => entry.kind),
      ['log', 'warning'],
    );
    assert.match(said[1]?.message ?? '', /serde in solo, 1\.0\.0 to 1\.1\.0/u);
  });

  it('does not warn for what an explicit install chose, or for a manager that runs no resolution', async () => {
    const chosen = harness();
    await chosen.holds.set({ held: true, id: 'serde', projectUris: [SOLO] });
    const done = chosen.holds.watch({ id: 'serde', projectUris: [SOLO] });
    chosen.moveTo('1.1.0');
    done();

    const edits = harness(false);
    await edits.holds.set({ held: true, id: 'serde', projectUris: [SOLO] });
    const edited = edits.holds.watch();
    edits.moveTo('1.1.0');
    edited();

    assert.deepEqual([...chosen.said, ...edits.said], []);
  });

  it('marks as shared what the manager says a change of would move, beside its own holds', async () => {
    const packages: { id: string; installs: Install[] }[] = [
      {
        id: 'serde',
        installs: [
          { projectName: 'a', projectUri: A, version: '1' },
          { projectName: 'b', projectUri: B, version: '1' },
          { projectName: 'solo', projectUri: SOLO, version: '1' },
        ],
      },
    ];
    const holds = new ManagerHolds(new HoldStore(memoryHoldStorage(), (name) => name), {
      log: () => undefined,
      packages: () => packages,
      projects: () => [{ uri: A }, { uri: B }, { uri: SOLO }],
      sharedBy: (_id, install) => install.projectUri === B,
      showError: () => undefined,
      showWarning: () => undefined,
    });
    await holds.set({ held: true, id: 'serde', projectUris: [A] });

    assert.deepEqual(
      holds.marked()[0]?.installs.map((install) => install.held ?? false),
      ['here', 'shared', false],
    );
  });
});
