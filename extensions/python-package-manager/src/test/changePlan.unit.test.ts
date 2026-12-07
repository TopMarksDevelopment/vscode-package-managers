import assert from 'node:assert/strict';

import type { Plan } from '../extension/changePlan';
import {
  planConsolidate,
  planCreateLock,
  planInstall,
  planUninstall,
  planUpdate,
} from '../extension/changePlan';
import { REQUIREMENTS_READ_ONLY } from '../extension/changeGuards';
import type { ProjectSummary } from '../shared/model';
import { found, listOf, project, reference } from './support/changes';
import { normalizeName } from '../shared/names';
import { workspaceShareGroup } from '../../../../src/family/extension/holds';
import { storeHolding } from '../../../../src/family/test/support/holdStorage';

const DEV = { kind: 'group', name: 'dev' } as const;
const shape = (plan: Plan): unknown =>
  plan.steps.map((step) => [step.project.name, step.tool, step.change]);
const reasons = (plan: Plan): string[] =>
  plan.skipped.map((entry) => `${entry.project ?? '*'}: ${entry.reason}`);

const APP = project(
  'app',
  [
    reference('alpha', '>=1.0,<2', '1.0.0'),
    reference('beta', '==0.1.0', '0.1.0'),
    reference('delta', '>=1', '1.0.0', { section: DEV, table: 'dependency-groups' }),
  ],
  { sections: [DEV, { kind: 'optional', name: 'speed' }] },
);
const POET = project(
  'poet',
  [
    reference('alpha', '^1.0', '1.0.0', { syntax: 'poetry', table: 'poetry' }),
    reference('beta', '==0.1.0', '0.1.0'),
  ],
  { lock: { kind: 'read', relativePath: 'poet/poetry.lock' }, tool: 'poetry' },
);
const PIP = project(
  'pins.txt',
  [reference('alpha', '==1.0.0', '1.0.0', { table: 'requirements' })],
  {
    changeBlockedReason: REQUIREMENTS_READ_ONLY,
    kind: 'requirements',
    lock: { kind: 'none' },
    tool: undefined as never,
  },
);
const ALL = [APP, POET, PIP];
const uris = (...projects: ProjectSummary[]): string[] => projects.map((entry) => entry.uri);
const LOOKUPS = {
  alpha: found('3.0.0', '2.0.0', '1.2.0', '1.1.0', '1.0.0'),
  beta: found('0.2.0', '0.1.0'),
  delta: found('1.5.0', '1.0.0'),
};
const PACKAGES = listOf(ALL, LOOKUPS);

describe('planInstall', () => {
  const install = (id: string, version: string, projects: ProjectSummary[], extra = {}): Plan =>
    planInstall({
      id,
      packages: PACKAGES,
      projectUris: uris(...projects),
      projects: ALL,
      version,
      ...extra,
    });

  it('adds a package a project does not declare as an exact pin, spelt as it was given', () => {
    const plan = install('gamma-pkg', '1.0.0', [APP, POET], { name: 'Gamma_Pkg' });

    assert.deepEqual(shape(plan), [
      [
        'app',
        'uv',
        { name: 'Gamma_Pkg', section: { kind: 'runtime' }, type: 'add', version: '1.0.0' },
      ],
      [
        'poet',
        'poetry',
        { name: 'Gamma_Pkg', section: { kind: 'runtime' }, type: 'add', version: '1.0.0' },
      ],
    ]);
    assert.deepEqual(plan.steps[0]?.expectations, [
      {
        id: 'gamma-pkg',
        pin: '1.0.0',
        projectName: 'app',
        projectUri: APP.uri,
        section: { kind: 'runtime' },
        version: '1.0.0',
      },
    ]);
  });

  it('adds to a group or an extra only where the project has it, by the project’s own name for it', () => {
    const plan = install('gamma', '1.0.0', [APP, POET], {
      section: { kind: 'group', name: 'Dev' },
    });

    assert.deepEqual(shape(plan), [
      ['app', 'uv', { name: 'gamma', section: DEV, type: 'add', version: '1.0.0' }],
    ]);
    assert.deepEqual(reasons(plan), ['poet: poet has no group Dev.']);
    assert.deepEqual(reasons(install('alpha', '1.1.0', [APP], { section: DEV })), [
      'app: It is already declared in app, so it is not added to another table here.',
    ]);
  });

  it('replaces a pin with a pin, and keeps a range: the lock moves within it', () => {
    assert.deepEqual(shape(install('beta', '0.2.0', [APP])), [
      ['app', 'uv', { name: 'beta', section: { kind: 'runtime' }, type: 'add', version: '0.2.0' }],
    ]);
    assert.deepEqual(shape(install('alpha', '1.1.0', [APP])), [
      ['app', 'uv', { name: 'alpha', type: 'lock', version: '1.1.0' }],
    ]);

    const outside = install('alpha', '2.0.0', [APP]);

    assert.deepEqual(outside.steps, []);
    assert.match(
      reasons(outside)[0] ?? '',
      />=1\.0,<2 does not allow 2\.0\.0, and a range is never rewritten/u,
    );
  });

  it('asks Poetry only for the one version its update would lock', () => {
    assert.deepEqual(shape(install('alpha', '1.2.0', [POET])), [
      ['poet', 'poetry', { name: 'alpha', type: 'lock', version: '1.2.0' }],
    ]);

    const lower = install('alpha', '1.1.0', [POET]);

    assert.deepEqual(lower.steps, []);
    assert.match(
      reasons(lower)[0] ?? '',
      /Poetry cannot be told which version to lock.*which is 1\.2\.0/u,
    );
  });

  it('leaves alone what is already there, a requirements file, and what a guard refuses', () => {
    const marked = project('marked', [
      reference('alpha', '==1.0.0', '1.0.0', { requirementBlockedReason: 'It has a marker.' }),
    ]);
    const twice = project('twice', [
      reference('alpha', '==1.0.0', '1.0.0'),
      reference('Alpha', '==1.0.0', '1.0.0'),
    ]);
    const projects = [APP, PIP, marked, twice];
    const plan = planInstall({
      id: 'alpha',
      packages: listOf(projects),
      projectUris: [...uris(...projects), 'file:///elsewhere/pyproject.toml'],
      projects,
      version: '1.0.0',
    });

    assert.deepEqual(plan.steps, []);
    assert.deepEqual(reasons(plan), [
      'app: app already has 1.0.0 in the dependencies.',
      `pins.txt: ${REQUIREMENTS_READ_ONLY}`,
      'marked: It has a marker.',
      'twice: It is declared more than once in the same table, and a command cannot say which is meant: change it in pyproject.toml.',
    ]);
  });
});

describe('planUninstall', () => {
  it('removes once from each table that declares it, and nothing where a guard refuses', () => {
    const both = project('both', [
      reference('alpha', '>=1', '1.0.0'),
      reference('alpha', '>=1', '1.0.0', { section: DEV }),
      reference('Alpha', '<3', '1.0.0', { section: DEV }),
      reference('alpha', '>=1', '1.0.0', {
        removeBlockedReason: 'Not from an extra.',
        section: { kind: 'optional', name: 'speed' },
      }),
    ]);
    const projects = [both, PIP, APP];
    const plan = planUninstall({
      id: 'alpha',
      packages: listOf(projects),
      projectUris: uris(both, PIP),
      projects,
    });

    assert.deepEqual(shape(plan), [
      ['both', 'uv', { name: 'alpha', section: { kind: 'runtime' }, type: 'remove' }],
      ['both', 'uv', { name: 'alpha', section: DEV, type: 'remove' }],
    ]);
    assert.deepEqual(reasons(plan), [
      'both: Not from an extra.',
      `pins.txt: ${REQUIREMENTS_READ_ONLY}`,
    ]);
    assert.equal(plan.steps[0]?.expectations[0]?.removed, true);
  });

  it('plans nothing for a project that does not declare it, or that the host did not list', () => {
    const plan = planUninstall({
      id: 'gamma',
      packages: PACKAGES,
      projectUris: [...uris(APP), 'file:///etc/passwd'],
      projects: ALL,
    });

    assert.deepEqual(plan, { skipped: [], steps: [] });
  });
});

describe('planUpdate', () => {
  const update = (ids: string[], lockOnly: boolean, projects = ALL): Plan =>
    planUpdate({
      ids,
      lockOnly,
      packages: PACKAGES,
      projectUris: uris(...projects),
      projects: ALL,
    });

  it('moves the lock where the requirement allows the update, and as far as it allows otherwise', () => {
    const plan = update(['alpha', 'delta'], true, [APP, POET]);

    assert.deepEqual(shape(plan), [
      ['app', 'uv', { name: 'alpha', type: 'lock', version: '1.2.0' }],
      ['poet', 'poetry', { name: 'alpha', type: 'lock', version: '1.2.0' }],
      ['app', 'uv', { name: 'delta', type: 'lock', version: '1.5.0' }],
    ]);
    assert.deepEqual(plan.skipped, []);
  });

  it('replaces a pin from its own row only: Update all writes no requirement', () => {
    assert.deepEqual(shape(update(['beta'], false, [APP])), [
      ['app', 'uv', { name: 'beta', section: { kind: 'runtime' }, type: 'add', version: '0.2.0' }],
    ]);

    const all = update(['beta'], true, [APP]);

    assert.deepEqual(all.steps, []);
    assert.match(reasons(all)[0] ?? '', /pinned to 0\.1\.0, and Update all writes no requirement/u);
  });

  it('never writes a range: an update outside one with no room in it is left, with the reason', () => {
    const tight = project('tight', [reference('alpha', '>=1.0,<1.1', '1.0.0')]);
    const projects = [tight, PIP];
    const plan = planUpdate({
      ids: ['alpha'],
      lockOnly: false,
      packages: listOf(projects, LOOKUPS),
      projectUris: uris(...projects),
      projects,
    });

    assert.deepEqual(plan.steps, []);
    assert.deepEqual(reasons(plan), [
      'tight: 3.0.0 is outside >=1.0,<1.1, and a range is never rewritten from here: change it in pyproject.toml.',
      `pins.txt: ${REQUIREMENTS_READ_ONLY}`,
    ]);
  });

  it('runs one command for a lock that several members of a workspace share', () => {
    const workspace = { name: 'root', uri: 'file:///work/pyproject.toml' };
    const lock = { kind: 'read', relativePath: 'uv.lock' } as const;
    const one = project('one', [reference('alpha', '>=1', '1.0.0')], { lock, workspace });
    const two = project('two', [reference('Alpha', '>=1.0', '1.0.0')], { lock, workspace });
    const plan = planUpdate({
      ids: ['alpha', 'alpha'],
      lockOnly: true,
      packages: listOf([one, two], LOOKUPS),
      projectUris: uris(one, two),
      projects: [one, two],
    });

    assert.deepEqual(shape(plan), [
      ['one', 'uv', { name: 'alpha', type: 'lock', version: '3.0.0' }],
    ]);
    assert.deepEqual(
      plan.steps[0]?.expectations.map((entry) => [entry.projectName, entry.before, entry.version]),
      [
        ['one', '1.0.0', '3.0.0'],
        ['two', '1.0.0', '3.0.0'],
      ],
    );
  });
});

describe('planCreateLock', () => {
  it('creates one lock for a workspace, and never over a lock that is there', () => {
    const workspace = { name: 'root', uri: 'file:///work/root/pyproject.toml' };
    const none = { canCreateLock: true, lock: { kind: 'none' } } as const;
    const root = project('root', [], none);
    const member = project('member', [], { ...none, workspace });
    const poet = project('poet', [], { ...none, tool: 'poetry' });
    const unread = project('unread', [], {
      lock: { kind: 'unread', reason: 'x', relativePath: 'unread/uv.lock' },
    });
    const projects = [member, root, poet, APP, unread, PIP];
    const plan = planCreateLock({ projectUris: uris(...projects), projects });

    assert.deepEqual(shape(plan), [
      ['member', 'uv', { type: 'lockfile' }],
      ['poet', 'poetry', { type: 'lockfile' }],
    ]);
    assert.deepEqual(
      plan.steps[0]?.created?.map((entry) => entry.projectName),
      ['member', 'root'],
    );
    assert.deepEqual(reasons(plan), [
      'app: app already has a lock (app/uv.lock), which is never replaced from here.',
      'unread: unread/uv.lock could not be read, and is never replaced from here.',
      `pins.txt: ${REQUIREMENTS_READ_ONLY}`,
    ]);
  });
});

describe('planConsolidate', () => {
  it('moves each project to the highest version any has: a pin by a pin, a range by its lock', () => {
    const high = project('high', [
      reference('alpha', '>=1', '1.2.0'),
      reference('beta', '==0.2.0', '0.2.0'),
    ]);
    const projects = [APP, high, POET, PIP];
    const packages = listOf(projects, LOOKUPS);
    const plan = planConsolidate({
      ids: ['alpha', 'beta', 'delta'],
      packages,
      projectUris: uris(...projects),
      projects,
    });

    assert.deepEqual(shape(plan), [
      ['app', 'uv', { name: 'alpha', type: 'lock', version: '1.2.0' }],
      ['poet', 'poetry', { name: 'alpha', type: 'lock', version: '1.2.0' }],
      ['app', 'uv', { name: 'beta', section: { kind: 'runtime' }, type: 'add', version: '0.2.0' }],
      [
        'poet',
        'poetry',
        { name: 'beta', section: { kind: 'runtime' }, type: 'add', version: '0.2.0' },
      ],
    ]);
    assert.deepEqual(reasons(plan), [`pins.txt: ${REQUIREMENTS_READ_ONLY}`]);
  });

  it('plans nothing for projects that were not chosen', () => {
    const high = project('high', [reference('alpha', '>=1', '1.2.0')]);
    const projects = [APP, high];

    assert.deepEqual(
      shape(
        planConsolidate({
          ids: ['alpha'],
          packages: listOf(projects),
          projectUris: uris(high),
          projects,
        }),
      ),
      [],
    );
  });
});

/*
 * Holds, as the host plans with them: Update all, Update selected, a row's Update and Consolidate
 * all plan from `HoldStore.without` over the packages, grouped by uv workspace (see `holds.ts`).
 */
describe('holds, as the host plans with them', () => {
  const workspace = { name: 'root', uri: 'file:///work/pyproject.toml' };
  const lock = { kind: 'read', relativePath: 'uv.lock' } as const;
  const one = project('one', [reference('alpha', '>=1', '1.0.0')], { lock, workspace });
  const two = project('two', [reference('alpha', '>=1', '1.0.0')], { lock, workspace });
  const high = project('high', [reference('alpha', '>=1', '1.2.0')]);
  const projects = [APP, one, two, high];
  const packages = listOf(projects, LOOKUPS);

  async function free(heldIn: readonly ProjectSummary[]) {
    // Written another way than the declarations: PEP 503 makes it the same package.
    const store = await storeHolding(normalizeName, 'ALPHA', uris(...heldIn));
    return store.without(packages, workspaceShareGroup(projects));
  }

  it('plans no update of a held package, from Update all, Update selected or its row', async () => {
    const held = await free([APP]);

    for (const lockOnly of [true, false]) {
      const request = { ids: ['alpha'], lockOnly, projectUris: uris(APP), projects };
      assert.ok(planUpdate({ ...request, packages }).steps.length > 0, 'unheld, it moves');
      assert.deepEqual(planUpdate({ ...request, packages: held }).steps, []);
    }
  });

  it('leaves a held member alone when another member of its workspace is updated', async () => {
    const plan = planUpdate({
      ids: ['alpha'],
      lockOnly: true,
      packages: await free([one]),
      projectUris: uris(two, APP),
      projects,
    });

    assert.deepEqual(
      plan.steps.map((step) => step.project.name),
      ['app'],
    );
  });

  it('plans no Consolidate of a held package', async () => {
    const request = { ids: ['alpha'], projectUris: uris(APP), projects };

    assert.ok(planConsolidate({ ...request, packages }).steps.length > 0);
    assert.deepEqual(planConsolidate({ ...request, packages: await free([APP]) }).steps, []);
  });

  it('still installs a version chosen in the details: that is an explicit choice', () => {
    const plan = planInstall({
      id: 'alpha',
      packages,
      projectUris: uris(APP),
      projects,
      version: '1.2.0',
    });

    assert.equal(plan.steps.length, 1);
  });
});
