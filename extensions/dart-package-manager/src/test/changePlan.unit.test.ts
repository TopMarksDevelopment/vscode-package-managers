import assert from 'node:assert/strict';

import type { PlanContext } from '../extension/changePlan';
import { planConsolidate, planInstall, planUninstall, planUpdate } from '../extension/changePlan';
import type { HostedSource } from '../extension/projects';
import { declarationKey } from '../extension/projects';
import type { InstalledPackage, PackageInstall, ProjectSummary } from '../shared/model';
import { workspaceShareGroup } from '../../../../src/family/extension/holds';
import { storeHolding } from '../../../../src/family/test/support/holdStorage';

const project = (name: string, extra: Partial<ProjectSummary> = {}): ProjectSummary => ({
  environment: { sdk: '^3.6.0' },
  flutter: false,
  ignoredAdvisories: [],
  lock: { kind: 'read', relativePath: `${name}/pubspec.lock` },
  name,
  notes: [],
  packages: [],
  relativePath: `${name}/pubspec.yaml`,
  uri: `/ws/${name}/pubspec.yaml`,
  ...extra,
});

const install = (projectName: string, extra: Partial<PackageInstall> = {}): PackageInstall => ({
  constraint: '^1.0.0',
  locked: '1.0.0',
  notes: [],
  overridden: false,
  projectName,
  projectUri: `/ws/${projectName}/pubspec.yaml`,
  retracted: false,
  section: 'dependencies',
  source: 'hosted',
  vulnerabilities: [],
  ...extra,
});

const entry = (id: string, installs: PackageInstall[], extra: Partial<InstalledPackage> = {}) => ({
  id,
  installs,
  lookup: 'found' as const,
  name: id,
  ...extra,
});

function context(
  projects: ProjectSummary[],
  packages: InstalledPackage[],
  sources: Record<string, HostedSource> = {},
): PlanContext {
  const hostedSources = new Map<string, HostedSource>();

  for (const item of packages) {
    for (const each of item.installs) {
      hostedSources.set(
        declarationKey(each.projectUri, each.section, item.id),
        sources[`${each.projectName}/${item.id}`] ?? { kind: 'default' },
      );
    }
  }

  return { hostedSources, packages, projects };
}

const APP = project('app');
const LIB = project('lib');
const uris = (...projects: ProjectSummary[]) => projects.map((each) => each.uri);

describe('planInstall', () => {
  it('adds a new declaration as ^version in the section asked, at the default repository', () => {
    const plan = planInstall(context([APP], []), {
      dev: true,
      id: 'alpha',
      projectUris: uris(APP),
      version: '1.2.0',
    });

    assert.deepEqual(plan.skipped, []);
    assert.deepEqual(plan.steps[0]?.change, {
      name: 'alpha',
      section: 'dev_dependencies',
      type: 'add',
      version: '1.2.0',
    });
    assert.equal(plan.steps[0]?.expectations[0]?.constraint, '^1.2.0');
  });

  it('rewrites a declared one in its own section, keeping the repository it names', () => {
    const plan = planInstall(
      context([APP], [entry('alpha', [install('app', { section: 'dev_dependencies' })])], {
        'app/alpha': { kind: 'url', url: 'https://corp.example/pub/' },
      }),
      { id: 'alpha', projectUris: uris(APP), version: '2.0.0' },
    );

    assert.deepEqual(plan.steps[0]?.change, {
      hostedUrl: 'https://corp.example/pub/',
      name: 'alpha',
      section: 'dev_dependencies',
      type: 'add',
      version: '2.0.0',
    });
    assert.equal(plan.steps[0]?.expectations[0]?.constraintBefore, '^1.0.0');
  });

  it('never moves a declared package to the other section', () => {
    const plan = planInstall(context([APP], [entry('alpha', [install('app')])]), {
      dev: true,
      id: 'alpha',
      projectUris: uris(APP),
      version: '2.0.0',
    });

    assert.equal(plan.steps.length, 0);
    assert.match(plan.skipped[0]?.reason ?? '', /already declared in dependencies/u);
  });

  it('leaves what cannot be changed, with the reason, and a project it did not list', () => {
    const plan = planInstall(
      context(
        [APP, project('lib', { changeBlockedReason: 'Dart was not found.' })],
        [entry('alpha', [install('app', { changeBlockedReason: 'It is overridden.' })])],
      ),
      {
        id: 'alpha',
        projectUris: [...uris(APP, LIB), '/ws/../etc/pubspec.yaml'],
        version: '2.0.0',
      },
    );

    assert.equal(plan.steps.length, 0);
    assert.deepEqual(
      plan.skipped.map((each) => each.reason),
      ['It is overridden.', 'Dart was not found.'],
    );
  });

  it('says a declaration that already asks for ^version needs nothing', () => {
    const plan = planInstall(
      context([APP], [entry('alpha', [install('app', { constraint: '^2.0.0', locked: '2.0.0' })])]),
      { id: 'alpha', projectUris: uris(APP), version: '2.0.0' },
    );

    assert.equal(plan.steps.length, 0);
    assert.match(plan.skipped[0]?.reason ?? '', /already/u);
  });

  it('refuses a hosted declaration whose repository is not known, rather than move it to the default', () => {
    const plan = planInstall(
      { hostedSources: new Map(), packages: [entry('alpha', [install('app')])], projects: [APP] },
      { id: 'alpha', projectUris: uris(APP), version: '2.0.0' },
    );

    assert.equal(plan.steps.length, 0);
    assert.match(plan.skipped[0]?.reason ?? '', /repository/u);
  });
});

describe('planUninstall', () => {
  it('removes a declaration, and leaves one that cannot be changed', () => {
    const plan = planUninstall(
      context(
        [APP, LIB],
        [
          entry('alpha', [
            install('app'),
            install('lib', { changeBlockedReason: 'A git dependency.' }),
          ]),
        ],
      ),
      { id: 'alpha', projectUris: uris(APP, LIB) },
    );

    assert.deepEqual(
      plan.steps.map((step) => [step.project.name, step.change]),
      [['app', { name: 'alpha', type: 'remove' }]],
    );
    assert.equal(plan.steps[0]?.expectations[0]?.removed, true);
    assert.deepEqual(
      plan.skipped.map((each) => each.project),
      ['lib'],
    );
  });
});

describe('planUpdate', () => {
  const within = install('app', { updateRoute: 'within', updateVersion: '1.4.0' });
  const past = install('app', {
    lockUpdateVersion: '1.4.0',
    updateRoute: 'past',
    updateVersion: '2.0.0',
  });

  it('moves the lock within the constraint with pub upgrade name', () => {
    const plan = planUpdate(context([APP], [entry('alpha', [within])]), {
      ids: ['alpha'],
      lockOnly: false,
      projectUris: uris(APP),
    });

    assert.deepEqual(plan.steps[0]?.change, { name: 'alpha', type: 'upgrade' });
    assert.equal(plan.steps[0]?.expectations[0]?.locked, '1.4.0');
    assert.equal(plan.steps[0]?.expectations[0]?.constraint, '^1.0.0');
  });

  it('raises the constraint for a row past it, from its own Update only', () => {
    const own = planUpdate(context([APP], [entry('alpha', [past])]), {
      ids: ['alpha'],
      lockOnly: false,
      projectUris: uris(APP),
    });

    assert.deepEqual(own.steps[0]?.change, {
      name: 'alpha',
      section: 'dependencies',
      type: 'add',
      version: '2.0.0',
    });

    // The owner's decision: Update all moves within the constraint only.
    const all = planUpdate(context([APP], [entry('alpha', [past])]), {
      ids: ['alpha'],
      lockOnly: true,
      projectUris: uris(APP),
    });

    assert.deepEqual(all.steps[0]?.change, { name: 'alpha', type: 'upgrade' });
    assert.equal(all.steps[0]?.expectations[0]?.locked, '1.4.0');

    const nothingWithin = planUpdate(
      context(
        [APP],
        [entry('alpha', [install('app', { updateRoute: 'past', updateVersion: '2.0.0' })])],
      ),
      { ids: ['alpha'], lockOnly: true, projectUris: uris(APP) },
    );

    assert.equal(nothingWithin.steps.length, 0);
    assert.match(nothingWithin.skipped[0]?.reason ?? '', /Update all moves only within/u);
  });

  it('refuses to move the lock while it does not match the pubspec', () => {
    const plan = planUpdate(
      context(
        [project('app', { lockStale: 'pubspec.lock does not match the pubspec.' })],
        [entry('alpha', [within])],
      ),
      { ids: ['alpha'], lockOnly: true, projectUris: uris(APP) },
    );

    assert.equal(plan.steps.length, 0);
    assert.match(plan.skipped[0]?.reason ?? '', /does not match/u);
  });

  it('runs one upgrade for members that share a workspace lock, and names them', () => {
    const lock = { kind: 'read' as const, relativePath: 'pubspec.lock' };
    const workspace = { name: 'root', uri: '/ws/pubspec.yaml' };
    const a = project('a', { lock, workspace });
    const b = project('b', { lock, workspace });
    const plan = planUpdate(
      context(
        [a, b],
        [
          entry('alpha', [
            install('a', { updateRoute: 'within', updateVersion: '1.4.0' }),
            install('b', { updateRoute: 'within', updateVersion: '1.4.0' }),
          ]),
        ],
      ),
      { ids: ['alpha'], lockOnly: true, projectUris: uris(a, b) },
    );

    assert.equal(plan.steps.length, 1);
    assert.equal(plan.steps[0]?.expectations.length, 2);
  });

  it('never runs anything for an install with an unknown route, or one that cannot be changed', () => {
    const plan = planUpdate(
      context(
        [APP, LIB],
        [
          entry('alpha', [
            install('app', {
              updateNote: 'Could not compare.',
              updateRoute: 'unknown',
              updateVersion: '2.0.0',
            }),
            install('lib', {
              changeBlockedReason: 'It is overridden.',
              updateRoute: 'within',
              updateVersion: '1.4.0',
            }),
          ]),
        ],
      ),
      { ids: ['alpha'], lockOnly: false, projectUris: uris(APP, LIB) },
    );

    assert.equal(plan.steps.length, 0);
    assert.deepEqual(
      plan.skipped.map((each) => each.reason),
      ['Could not compare.', 'It is overridden.'],
    );
  });
});

describe('planConsolidate', () => {
  it('follows what the host marked: the lock alone, or a raised constraint, and names what is held', () => {
    const plan = planConsolidate(
      context(
        [APP, LIB, project('other')],
        [
          entry(
            'alpha',
            [
              install('app', {
                consolidation: { kind: 'move', version: '2.1.0', via: 'upgrade' },
                constraint: '^2.0.0',
                locked: '2.0.0',
              }),
              install('lib', { consolidation: { kind: 'move', version: '2.1.0', via: 'add' } }),
              install('other', { consolidation: { kind: 'hold', reason: 'Held.' } }),
            ],
            { consolidation: { kind: 'needed', version: '2.1.0' } },
          ),
        ],
      ),
      { ids: ['alpha'], projectUris: uris(APP, LIB, project('other')) },
    );

    assert.deepEqual(
      plan.steps.map((step) => step.change),
      [
        { name: 'alpha', type: 'upgrade' },
        { name: 'alpha', section: 'dependencies', type: 'add', version: '2.1.0' },
      ],
    );
    assert.deepEqual(
      plan.skipped.map((each) => each.reason),
      ['Held.'],
    );
  });
});

/*
 * Holds, as the host plans with them: Update all, Update selected, a row's Update and Consolidate
 * all plan from `HoldStore.without` over the packages, grouped by pub workspace (see `holds.ts`).
 */
describe('holds, as the host plans with them', () => {
  const lock = { kind: 'read' as const, relativePath: 'pubspec.lock' };
  const workspace = { name: 'root', uri: '/ws/pubspec.yaml' };
  const A = project('a', { lock, workspace });
  const B = project('b', { lock, workspace });
  const projects = [A, B, APP];
  const alpha = entry(
    'alpha',
    ['a', 'b', 'app'].map((name) =>
      install(name, {
        consolidation: { kind: 'move', version: '1.4.0', via: 'upgrade' },
        updateRoute: 'within',
        updateVersion: '1.4.0',
      }),
    ),
    { consolidation: { kind: 'needed', version: '1.4.0' } },
  );

  async function free(heldIn: readonly ProjectSummary[]): Promise<InstalledPackage[]> {
    const store = await storeHolding((name) => name, 'alpha', uris(...heldIn));
    return store.without([alpha], workspaceShareGroup(projects));
  }

  it('plans no update of a held package, from Update all, Update selected or its row', async () => {
    const packages = await free([APP]);

    for (const lockOnly of [true, false]) {
      const request = { ids: ['alpha'], lockOnly, projectUris: uris(APP) };
      assert.equal(planUpdate(context(projects, [alpha]), request).steps.length, 1);
      assert.deepEqual(planUpdate(context(projects, packages), request).steps, []);
    }
  });

  it('leaves a held member alone when another member of its workspace is updated', async () => {
    const plan = planUpdate(context(projects, await free([A])), {
      ids: ['alpha'],
      lockOnly: true,
      projectUris: uris(B, APP),
    });

    assert.deepEqual(
      plan.steps.map((step) => step.project.name),
      ['app'],
    );
  });

  it('plans no Consolidate of a held package', async () => {
    const request = { ids: ['alpha'], projectUris: uris(APP) };

    assert.equal(planConsolidate(context(projects, [alpha]), request).steps.length, 1);
    assert.deepEqual(planConsolidate(context(projects, await free([APP])), request).steps, []);
  });

  it('still installs a version chosen in the details: that is an explicit choice', () => {
    const plan = planInstall(context(projects, [alpha]), {
      id: 'alpha',
      projectUris: uris(APP),
      version: '1.4.0',
    });

    assert.equal(plan.steps.length, 1);
  });
});
