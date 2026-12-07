import assert from 'node:assert/strict';

import {
  planConsolidate,
  planCreateLock,
  planInstall,
  planUninstall,
  planUpdate,
} from '../extension/changePlan';
import type { InstalledPackage, PackageInstall, ProjectSummary } from '../shared/model';
import { workspaceShareGroup } from '../../../../src/family/extension/holds';
import { storeHolding } from '../../../../src/family/test/support/holdStorage';

function project(name: string, extra: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    lock: { kind: 'read', relativePath: 'Cargo.lock', version: 4 },
    name,
    notes: [],
    packages: [],
    relativePath: `${name}/Cargo.toml`,
    uri: `file:///work/${name}/Cargo.toml`,
    ...extra,
  };
}

function install(
  projectName: string,
  extra: Partial<PackageInstall> & { key: string },
): PackageInstall {
  return {
    baseline: '1.0.0',
    informational: [],
    inherited: false,
    kind: 'runtime',
    optional: false,
    projectName,
    projectUri: `file:///work/${projectName}/Cargo.toml`,
    requirement: '1',
    source: 'registry',
    vulnerabilities: [],
    yanked: false,
    ...extra,
  };
}

const entry = (id: string, ...installs: PackageInstall[]): InstalledPackage => ({
  id,
  installs,
  lookup: 'found',
});

const A = project('a');
const B = project('b');
const uris = (...projects: ProjectSummary[]): string[] =>
  projects.map((candidate) => candidate.uri);

describe('planInstall', () => {
  it('adds a crate no project declares to the chosen projects, in the runtime section by default', () => {
    const plan = planInstall({
      id: 'serde',
      packages: [],
      projects: [A, B],
      projectUris: uris(A, B),
      version: '1.0.200',
    });

    assert.deepEqual(
      plan.steps.map((step) => [step.project.name, step.change]),
      [
        ['a', { kind: 'runtime', name: 'serde', type: 'add', version: '1.0.200' }],
        ['b', { kind: 'runtime', name: 'serde', type: 'add', version: '1.0.200' }],
      ],
    );
    assert.deepEqual(plan.steps[0]?.expectations, [
      {
        key: 'serde',
        kind: 'runtime',
        name: 'serde',
        projectName: 'a',
        projectUri: A.uri,
        requirement: '1.0.200',
        version: '1.0.200',
      },
    ]);
    assert.deepEqual(plan.skipped, []);
  });

  it('puts a new dependency in the dev or build section when asked, but never moves a declared one', () => {
    const plan = planInstall({
      id: 'serde',
      kind: 'development',
      packages: [entry('serde', install('a', { key: 'serde' }))],
      projects: [A, B],
      projectUris: uris(A, B),
      version: '1.0.200',
    });

    assert.deepEqual(
      plan.steps.map((step) => [step.project.name, step.change.type === 'add' && step.change.kind]),
      [['b', 'development']],
    );
    assert.match(plan.skipped[0]?.reason ?? '', /already declared in a.*Remove it first/su);
  });

  it('changes a declaration in its own section, and one per section when it is declared twice', () => {
    const plan = planInstall({
      id: 'serde',
      packages: [
        entry(
          'serde',
          install('a', { key: 'serde' }),
          install('a', { key: 'serde', kind: 'development' }),
        ),
      ],
      projects: [A],
      projectUris: uris(A),
      version: '1.0.200',
    });

    assert.deepEqual(
      plan.steps.map((step) => step.change.type === 'add' && step.change.kind),
      ['runtime', 'development'],
    );
  });

  it('moves only the lock when the version offered is one the requirement already allows', () => {
    const plan = planInstall({
      id: 'serde',
      packages: [
        entry(
          'serde',
          install('a', { key: 'serde', updateRoute: 'lock', updateVersion: '1.0.229' }),
        ),
      ],
      projects: [A],
      projectUris: uris(A),
      version: '1.0.229',
    });

    assert.deepEqual(plan.steps[0]?.change, {
      from: '1.0.0',
      name: 'serde',
      to: '1.0.229',
      type: 'lock',
    });
  });

  it('leaves out, with the reason, what Cargo could not change safely or at all', () => {
    const blocked = project('blocked', { changeBlockedReason: 'No Cargo.lock: …' });
    const plan = planInstall({
      id: 'serde',
      packages: [
        entry(
          'serde',
          install('inherits', {
            inherited: true,
            key: 'serde',
            requirementBlockedReason: 'Inherited from [workspace.dependencies]: edit it there.',
          }),
          install('renames', {
            key: 'renamed',
            requirementBlockedReason: 'Renamed here (renamed is serde): change it in Cargo.toml.',
          }),
        ),
      ],
      projects: [blocked, project('inherits'), project('renames'), A],
      projectUris: uris(blocked, project('inherits'), project('renames'), A),
      version: '1.0.200',
    });

    assert.deepEqual(
      plan.steps.map((step) => step.project.name),
      ['a'],
    );
    assert.deepEqual(
      plan.skipped.map((entry) => entry.project),
      ['blocked', 'inherits', 'renames'],
    );
  });

  it('ignores a project location the host did not discover', () => {
    const plan = planInstall({
      id: 'serde',
      packages: [],
      projects: [A],
      projectUris: ['file:///etc/passwd', 'file:///work/elsewhere/Cargo.toml'],
      version: '1.0.0',
    });

    assert.deepEqual(plan, { skipped: [], steps: [] });
  });
});

describe('planUninstall', () => {
  it('removes each declaration by its key and section, an inherited one and a renamed one included', () => {
    const plan = planUninstall({
      id: 'log',
      packages: [
        entry(
          'log',
          install('a', { key: 'log' }),
          install('a', { key: 'logger', kind: 'build' }),
          install('b', { inherited: true, key: 'log' }),
        ),
      ],
      projects: [A, B],
      projectUris: uris(A, B),
    });

    assert.deepEqual(
      plan.steps.map((step) => [step.project.name, step.change]),
      [
        ['a', { key: 'log', kind: 'runtime', type: 'remove' }],
        ['a', { key: 'logger', kind: 'build', type: 'remove' }],
        ['b', { key: 'log', kind: 'runtime', type: 'remove' }],
      ],
    );
    assert.equal(plan.steps[0]?.expectations[0]?.removed, true);
  });

  it('leaves alone what no Cargo command removes, and projects that cannot be changed', () => {
    const blocked = project('blocked', { changeBlockedReason: 'No Cargo.lock: …' });
    const plan = planUninstall({
      id: 'log',
      packages: [
        entry(
          'log',
          install('a', { key: 'log', removeBlockedReason: 'Declared under [target.cfg(unix)].' }),
          install('blocked', { key: 'log' }),
        ),
      ],
      projects: [A, blocked],
      projectUris: uris(A, blocked),
    });

    assert.deepEqual(plan.steps, []);
    assert.equal(plan.skipped.length, 2);
  });
});

describe('planUpdate', () => {
  const lockUpdate = (projectName: string, extra: Partial<PackageInstall> = {}): PackageInstall =>
    install(projectName, {
      baseline: '1.0.95',
      key: 'serde',
      updateRoute: 'lock',
      updateVersion: '1.0.229',
      ...extra,
    });

  it('moves the lock to the version a requirement already allows, once for a lock the projects share', () => {
    const plan = planUpdate({
      ids: ['serde'],
      lockOnly: true,
      packages: [entry('serde', lockUpdate('a'), lockUpdate('b'))],
      projects: [A, B],
      projectUris: uris(A, B),
    });

    assert.equal(plan.steps.length, 1, 'both projects read the one Cargo.lock');
    assert.deepEqual(plan.steps[0]?.change, {
      from: '1.0.95',
      name: 'serde',
      to: '1.0.229',
      type: 'lock',
    });
    assert.deepEqual(
      plan.steps[0]?.expectations.map((expectation) => expectation.projectName),
      ['a', 'b'],
      'but the result is checked in each',
    );
  });

  it('runs a lock step for each lock file when projects have their own', () => {
    const own = project('own', {
      lock: { kind: 'read', relativePath: 'own/Cargo.lock', version: 4 },
    });
    const plan = planUpdate({
      ids: ['serde'],
      lockOnly: true,
      packages: [entry('serde', lockUpdate('a'), lockUpdate('own'))],
      projects: [A, own],
      projectUris: uris(A, own),
    });

    assert.equal(plan.steps.length, 2);
  });

  it('writes the new requirement for one crate, and for Update all moves only the lock', () => {
    const needsRequirement = install('a', {
      baseline: '0.8.5',
      key: 'rand',
      lockUpdateVersion: '0.8.6',
      requirement: '0.8',
      updateRoute: 'requirement',
      updateVersion: '0.9.2',
    });
    const single = planUpdate({
      ids: ['rand'],
      lockOnly: false,
      packages: [entry('rand', needsRequirement)],
      projects: [A],
      projectUris: uris(A),
    });
    const all = planUpdate({
      ids: ['rand'],
      lockOnly: true,
      packages: [entry('rand', needsRequirement)],
      projects: [A],
      projectUris: uris(A),
    });

    assert.deepEqual(single.steps[0]?.change, {
      kind: 'runtime',
      name: 'rand',
      type: 'add',
      version: '0.9.2',
    });
    assert.equal(single.steps[0]?.expectations[0]?.requirementBefore, '0.8');
    assert.deepEqual(all.steps[0]?.change, {
      from: '0.8.5',
      name: 'rand',
      to: '0.8.6',
      type: 'lock',
    });
  });

  it('says why an update was left: a blocked requirement, no room in the lock, or a blocked project', () => {
    const inherited = install('a', {
      baseline: '0.8.5',
      inherited: true,
      key: 'rand',
      requirement: '0.8',
      requirementBlockedReason: 'Inherited from [workspace.dependencies]: edit it there.',
      updateRoute: 'requirement',
      updateVersion: '0.9.2',
    });
    const stuck = install('b', {
      baseline: '0.8.5',
      key: 'rand',
      requirement: '=0.8.5',
      updateRoute: 'requirement',
      updateVersion: '0.9.2',
    });
    const blocked = project('c', { changeBlockedReason: 'No Cargo.lock: …' });
    const request = {
      ids: ['rand'],
      packages: [
        entry(
          'rand',
          inherited,
          stuck,
          install('c', {
            baseline: '0.8.5',
            key: 'rand',
            requirement: '=0.8.5',
            updateRoute: 'requirement',
            updateVersion: '0.9.2',
          }),
        ),
      ],
      projects: [A, B, blocked],
      projectUris: uris(A, B, blocked),
    };

    const single = planUpdate({ ...request, lockOnly: false });
    const all = planUpdate({ ...request, lockOnly: true });

    assert.deepEqual(
      single.steps.map((step) => step.project.name),
      ['b'],
    );
    assert.match(single.skipped.map((entry) => entry.reason).join(' '), /edit it there/u);
    assert.deepEqual(all.steps, []);
    assert.match(all.skipped.map((entry) => entry.reason).join(' '), /new requirement/u);
    assert.match(all.skipped.map((entry) => entry.reason).join(' '), /No Cargo\.lock/u);
  });

  it('plans nothing for a crate with no update, or for an id nobody declares', () => {
    const plan = planUpdate({
      ids: ['serde', 'nothing'],
      lockOnly: false,
      packages: [entry('serde', install('a', { key: 'serde' }))],
      projects: [A],
      projectUris: uris(A),
    });

    assert.deepEqual(plan, { skipped: [], steps: [] });
  });
});

describe('planCreateLock', () => {
  const none = { kind: 'none' } as const;
  const bare = (name: string, extra: Partial<ProjectSummary> = {}): ProjectSummary =>
    project(name, { canCreateLock: true, lock: none, ...extra });

  it('creates the lock once for the workspace the chosen projects share, and checks every member', () => {
    const root = bare('root', { uri: 'file:///work/Cargo.toml' });
    const a = bare('a', { workspace: { name: 'root', uri: root.uri } });
    const b = bare('b', { workspace: { name: 'root', uri: root.uri } });
    const plan = planCreateLock({ projects: [root, a, b], projectUris: [a.uri, b.uri] });

    assert.equal(plan.steps.length, 1);
    assert.deepEqual(plan.steps[0]?.change, { type: 'lockfile' });
    assert.equal(plan.steps[0]?.project.name, 'a');
    assert.deepEqual(
      plan.steps[0]?.created?.map((entry) => entry.projectName),
      ['root', 'a', 'b'],
    );
    assert.deepEqual(plan.skipped, []);
  });

  it('never regenerates a lock that exists, since that would move every locked version', () => {
    const plan = planCreateLock({ projects: [A, bare('c')], projectUris: [A.uri, bare('c').uri] });

    assert.deepEqual(
      plan.steps.map((step) => step.project.name),
      ['c'],
    );
    assert.match(plan.skipped[0]?.reason ?? '', /already has a Cargo\.lock.*move/su);
  });

  it('does not offer it for a lock it could not read, or a location it did not discover', () => {
    const unread = project('u', {
      lock: { kind: 'unread', reason: 'version 9', relativePath: 'Cargo.lock' },
    });
    const plan = planCreateLock({
      projects: [unread],
      projectUris: [unread.uri, 'file:///etc/passwd'],
    });

    assert.deepEqual(plan.steps, []);
    assert.equal(plan.skipped.length, 1);
  });
});

describe('planConsolidate', () => {
  const rand = (projectName: string, requirement: string, extra: Partial<PackageInstall> = {}) =>
    install(projectName, { key: 'rand', requirement, ...extra });
  const pack = (...installs: PackageInstall[]): InstalledPackage => ({
    consolidation: { kind: 'needed', requirement: '0.9' },
    id: 'rand',
    installs,
    lookup: 'found',
  });
  const move = { kind: 'move', requirement: '0.9' } as const;

  it('writes the target requirement in each marked project, in the section the dependency is in', () => {
    const plan = planConsolidate({
      ids: ['rand'],
      packages: [
        pack(
          rand('a', '0.8', { consolidation: move }),
          rand('b', '0.7', { consolidation: move, kind: 'development' }),
          rand('c', '0.9'),
        ),
      ],
      projects: [A, B, project('c')],
      projectUris: uris(A, B, project('c')),
    });

    assert.deepEqual(
      plan.steps.map((step) => [step.project.name, step.change]),
      [
        ['a', { kind: 'runtime', name: 'rand', requirement: '0.9', type: 'require' }],
        ['b', { kind: 'development', name: 'rand', requirement: '0.9', type: 'require' }],
      ],
    );
    assert.deepEqual(plan.steps[0]?.expectations[0], {
      key: 'rand',
      kind: 'runtime',
      name: 'rand',
      projectName: 'a',
      projectUri: A.uri,
      requirement: '0.9',
      requirementBefore: '0.8',
    });
    assert.deepEqual(plan.skipped, []);
  });

  it('leaves out, with the reason, what is held, blocked, inherited or in a project that cannot change', () => {
    const blocked = project('blocked', { changeBlockedReason: 'No Cargo.lock: …' });
    const plan = planConsolidate({
      ids: ['rand'],
      packages: [
        pack(
          rand('a', '0.8', {
            consolidation: {
              kind: 'hold',
              reason: 'It is locked at 0.8.9, which 0.9 does not allow.',
            },
          }),
          rand('inherits', '0.8', {
            consolidation: move,
            inherited: true,
            requirementBlockedReason: 'Inherited from [workspace.dependencies]: edit it there.',
          }),
          rand('blocked', '0.8', { consolidation: move }),
          rand('b', '0.8', { consolidation: move }),
        ),
      ],
      projects: [A, B, project('inherits'), blocked],
      projectUris: uris(A, B, project('inherits'), blocked),
    });

    assert.deepEqual(
      plan.steps.map((step) => step.project.name),
      ['b'],
    );
    assert.deepEqual(
      plan.skipped.map((entry) => entry.project),
      ['a', 'inherits', 'blocked'],
    );
    assert.match(plan.skipped[0]?.reason ?? '', /locked at 0\.8\.9/u);
    assert.match(plan.skipped[1]?.reason ?? '', /edit it there/u);
  });

  it('names a crate that was left out whole, and ignores one that needs nothing or that nobody declares', () => {
    const plan = planConsolidate({
      ids: ['rand', 'quiet', 'ghost'],
      packages: [
        {
          consolidation: { kind: 'unavailable', reason: 'It is a path or git dependency in a.' },
          id: 'rand',
          installs: [rand('a', '0.8')],
          lookup: 'found',
        },
        { id: 'quiet', installs: [install('a', { key: 'quiet' })], lookup: 'found' },
      ],
      projects: [A],
      projectUris: uris(A),
    });

    assert.deepEqual(plan.steps, []);
    assert.deepEqual(plan.skipped, [
      { name: 'rand', reason: 'It is a path or git dependency in a.' },
    ]);
  });

  it('acts only on the projects chosen', () => {
    const plan = planConsolidate({
      ids: ['rand'],
      packages: [
        pack(rand('a', '0.8', { consolidation: move }), rand('b', '0.8', { consolidation: move })),
      ],
      projects: [A, B],
      projectUris: uris(B),
    });

    assert.deepEqual(
      plan.steps.map((step) => step.project.name),
      ['b'],
    );
  });
});

describe('changes to [workspace.dependencies]', () => {
  const ROOT = project('root', {
    changeBlockedReason:
      'A virtual workspace root has no package to change: use one of its members.',
  });
  const member = (name: string) => project(name, { workspace: { name: 'root', uri: ROOT.uri } });
  const M = member('m');
  const N = member('n');
  const shared = { key: 'serde', rootUri: ROOT.uri };
  const inherited = (name: string, extra: Partial<PackageInstall> = {}) =>
    install(name, { inherited: true, key: 'serde', workspaceEntry: shared, ...extra });
  const own = install('root', {
    key: 'serde',
    kind: 'workspace',
    workspaceEntry: shared,
  });
  const packages = (...installs: PackageInstall[]) => [entry('serde', ...installs)];

  it('edits the root’s entry once, however many inheriting members ask, and expects each to follow', () => {
    const plan = planInstall({
      id: 'serde',
      packages: packages(own, inherited('m'), inherited('n', { target: 'cfg(unix)' })),
      projects: [ROOT, M, N],
      projectUris: uris(M, N),
      version: '1.2.0',
    });

    assert.deepEqual(plan.skipped, []);
    assert.deepEqual(
      plan.steps.map((step) => [step.project.name, step.change, step.affects]),
      [
        [
          'root',
          { key: 'serde', name: 'serde', requirement: '1.2.0', type: 'workspace' },
          ['m', 'n'],
        ],
      ],
    );
    assert.deepEqual(
      plan.steps[0]?.expectations.map((expectation) => [
        expectation.projectName,
        expectation.kind,
        expectation.requirement,
        expectation.version,
        expectation.target,
      ]),
      [
        ['root', 'workspace', '1.2.0', undefined, undefined],
        ['m', 'runtime', '1.2.0', '1.2.0', undefined],
        ['n', 'runtime', '1.2.0', '1.2.0', 'cfg(unix)'],
      ],
    );
  });

  it('lets Install on a virtual root change its own entry, and nothing else there', () => {
    const plan = planInstall({
      id: 'serde',
      packages: packages(own, inherited('m')),
      projects: [ROOT, M],
      projectUris: uris(ROOT),
      version: '1.2.0',
    });

    assert.deepEqual(
      plan.steps.map((step) => step.change.type),
      ['workspace'],
    );
    assert.deepEqual(
      planInstall({
        id: 'log',
        packages: [],
        projects: [ROOT],
        projectUris: uris(ROOT),
        version: '1.0.0',
      }).steps,
      [],
    );
  });

  it('moves the lock instead when the version is already within the requirement', () => {
    const plan = planInstall({
      id: 'serde',
      packages: packages(own, inherited('m', { updateRoute: 'lock', updateVersion: '1.0.5' })),
      projects: [ROOT, M],
      projectUris: uris(M),
      version: '1.0.5',
    });

    assert.deepEqual(
      plan.steps.map((step) => step.change.type),
      ['lock'],
    );
  });

  it('updates past the requirement through the root, and Update all never does', () => {
    const asks = inherited('m', { updateRoute: 'requirement', updateVersion: '2.0.0' });
    const single = planUpdate({
      ids: ['serde'],
      lockOnly: false,
      packages: packages(own, asks),
      projects: [ROOT, M],
      projectUris: uris(M),
    });
    const all = planUpdate({
      ids: ['serde'],
      lockOnly: true,
      packages: packages(own, asks),
      projects: [ROOT, M],
      projectUris: uris(M),
    });

    assert.deepEqual(
      single.steps.map((step) => step.change),
      [{ key: 'serde', name: 'serde', requirement: '2.0.0', type: 'workspace' }],
    );
    assert.equal(
      all.steps.some((step) => step.change.type === 'workspace'),
      false,
    );
  });

  it('consolidates an inherited requirement through the root, once', () => {
    const move = { kind: 'move' as const, requirement: '0.9' };
    const plan = planConsolidate({
      ids: ['serde'],
      packages: [
        {
          ...entry(
            'serde',
            own,
            inherited('m', { consolidation: move }),
            inherited('n', { consolidation: move }),
          ),
          consolidation: { kind: 'needed', requirement: '0.9' },
        },
      ],
      projects: [ROOT, M, N],
      projectUris: uris(M, N),
    });

    assert.deepEqual(
      plan.steps.map((step) => step.change),
      [{ key: 'serde', name: 'serde', requirement: '0.9', type: 'workspace' }],
    );
  });

  it('refuses, with the reason, a root with no lock it can read and a key that is not a crate name', () => {
    const unlocked = { ...ROOT, lock: { kind: 'none' as const } };
    const noLock = planInstall({
      id: 'serde',
      packages: packages(inherited('m')),
      projects: [unlocked, M],
      projectUris: uris(M),
      version: '1.2.0',
    });
    const oddKey = { key: 'a b', rootUri: ROOT.uri };
    const badKey = planInstall({
      id: 'serde',
      packages: packages(inherited('m', { key: 'a b', workspaceEntry: oddKey })),
      projects: [ROOT, M],
      projectUris: uris(M),
      version: '1.2.0',
    });
    const unknownRoot = planInstall({
      id: 'serde',
      packages: packages(
        inherited('m', {
          workspaceEntry: { key: 'serde', rootUri: 'file:///elsewhere/Cargo.toml' },
        }),
      ),
      projects: [ROOT, M],
      projectUris: uris(M),
      version: '1.2.0',
    });

    for (const plan of [noLock, badKey, unknownRoot]) {
      assert.deepEqual(plan.steps, []);
      assert.equal(plan.skipped.length, 1);
    }

    assert.match(noLock.skipped[0]?.reason ?? '', /virtual workspace root|Cargo\.lock/u);
    assert.match(badKey.skipped[0]?.reason ?? '', /not a crate name/u);
  });
});

/*
 * Holds, as the host plans with them: Update all, Update selected, a row's Update and Consolidate
 * all plan from `HoldStore.without` over the crates, grouped by workspace (see `holds.ts`).
 */
describe('holds, as the host plans with them', () => {
  const ROOT = { name: 'work', uri: 'file:///work/Cargo.toml' };
  const MEMBER_A = project('a', { workspace: ROOT });
  const MEMBER_B = project('b', { workspace: ROOT });
  const SOLO = project('solo', {
    lock: { kind: 'read', relativePath: 'solo/Cargo.lock', version: 4 },
  });
  const projects = [MEMBER_A, MEMBER_B, SOLO];
  const canonical = (name: string): string => name.toLowerCase().replaceAll('_', '-');
  const serde = entry(
    'serde',
    ...['a', 'b', 'solo'].map((name) =>
      install(name, {
        baseline: '1.0.95',
        key: 'serde',
        updateRoute: 'lock',
        updateVersion: '1.0.229',
      }),
    ),
  );

  async function free(
    packages: readonly InstalledPackage[],
    heldIn: readonly ProjectSummary[],
  ): Promise<InstalledPackage[]> {
    const store = await storeHolding(canonical, 'Serde', uris(...heldIn));
    return store.without(packages, workspaceShareGroup(projects));
  }

  it('plans no update of a held crate, from Update all, Update selected or its row', async () => {
    const packages = await free([serde], [SOLO]);

    for (const lockOnly of [true, false]) {
      const request = { ids: ['serde'], lockOnly, projects, projectUris: uris(SOLO) };
      assert.equal(
        planUpdate({ ...request, packages: [serde] }).steps.length,
        1,
        'unheld, it moves',
      );
      assert.deepEqual(planUpdate({ ...request, packages }).steps, []);
    }
  });

  it('leaves a held member alone when another member of its workspace is updated', async () => {
    const plan = planUpdate({
      ids: ['serde'],
      lockOnly: true,
      packages: await free([serde], [MEMBER_A]),
      projects,
      projectUris: uris(MEMBER_B, SOLO),
    });

    assert.deepEqual(
      plan.steps.map((step) => step.project.name),
      ['solo'],
    );
  });

  it('plans no Consolidate of a held crate', async () => {
    const move = { kind: 'move', requirement: '1.0.229' } as const;
    const consolidating: InstalledPackage = {
      ...serde,
      consolidation: { kind: 'needed', requirement: '1.0.229' },
      installs: serde.installs.map((each) => ({ ...each, consolidation: move })),
    };
    const request = { ids: ['serde'], projects, projectUris: uris(SOLO) };

    assert.equal(planConsolidate({ ...request, packages: [consolidating] }).steps.length, 1);
    assert.deepEqual(
      planConsolidate({ ...request, packages: await free([consolidating], [SOLO]) }).steps,
      [],
    );
  });

  it('still installs a version chosen in the details: that is an explicit choice', () => {
    const plan = planInstall({
      id: 'serde',
      packages: [serde],
      projects,
      projectUris: uris(SOLO),
      version: '1.0.229',
    });

    assert.equal(plan.steps.length, 1);
  });
});
