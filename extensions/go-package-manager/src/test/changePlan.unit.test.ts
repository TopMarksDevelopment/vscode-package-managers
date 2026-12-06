import assert from 'node:assert/strict';

import {
  planConsolidate,
  planCreateLock,
  planInstall,
  planUninstall,
  planUpdate,
} from '../extension/changePlan';
import type { Plan } from '../extension/changePlan';
import { buildInstalledPackages } from '../extension/installedPackages';
import type { ModuleLookup } from '../extension/installedPackages';
import { discoverProjects } from '../extension/projects';
import { memoryFiles } from './support/files';
import { workspaceShareGroup } from '../../../../src/family/extension/holds';
import { storeHolding } from '../../../../src/family/test/support/holdStorage';

const SUM = 'example.test/alpha v1.0.0 h1:AAAA=\nexample.test/alpha v1.0.0/go.mod h1:BBBB=\n';

const FILES = {
  'a/go.mod':
    'module example.test/a\ngo 1.21\nrequire (\n\texample.test/alpha v1.0.0\n\texample.test/beta v0.1.0\n\texample.test/replaced v1.0.0\n)\nreplace example.test/replaced => ../x\nexclude example.test/alpha v1.2.0\n',
  'a/go.sum': SUM,
  'b/go.mod': 'module example.test/b\ngo 1.21\nrequire example.test/alpha v1.2.0\n',
  'b/go.sum': SUM,
  'c/go.mod': 'module example.test/c\ngo 1.21\nrequire example.test/alpha v1.1.0\n',
  'c/go.sum': SUM,
  'd/go.mod': 'module example.test/d\ngo 1.21\nrequire example.test/alpha v1.0.0\n',
  'e/go.mod': 'module example.test/e\ngo 1.21\n',
  'f/go.mod': 'module example.test/f\ngo 1.21\nrequire example.test/alpha v1.0.0\n',
  'f/vendor/modules.txt': '# example.test/alpha v1.0.0\n',
};
const FOUND = {
  goLines: new Map<string, string>([['v1.3.0', '1.99']]),
  retractions: [],
  status: 'found' as const,
};
const lookups = new Map<string, ModuleLookup>([
  ['example.test/alpha', { ...FOUND, versions: ['v1.3.0', 'v1.2.0', 'v1.1.0', 'v1.0.0'] }],
  ['example.test/beta', { ...FOUND, versions: ['v0.2.0', 'v0.1.0'] }],
]);

async function world(installedGo?: string) {
  const { projects } = await discoverProjects(memoryFiles(FILES));
  const packages = buildInstalledPackages(projects, lookups, new Map(), false, true, installedGo);
  const uri = (name: string) => projects.find((p) => p.name === `example.test/${name}`)?.uri ?? '';

  return { packages, projects, uri };
}

const steps = (plan: Plan) =>
  plan.steps.map((step) => [
    step.project.name,
    step.change.type,
    'path' in step.change ? step.change.path : '',
    'version' in step.change ? step.change.version : '',
  ]);
const skipped = (plan: Plan) => plan.skipped.map((entry) => [entry.project, entry.reason]);

/** The projects left alone, in order, each with a reason that says what it should. */
function assertSkipped(
  plan: Plan,
  expected: readonly (readonly [string | undefined, RegExp])[],
): void {
  assert.equal(plan.skipped.length, expected.length, JSON.stringify(skipped(plan)));

  expected.forEach(([project, reason], index) => {
    assert.equal(plan.skipped[index]?.project, project);
    assert.match(plan.skipped[index]?.reason ?? '', reason);
  });
}

describe('planInstall', () => {
  it('gets the chosen version in each project, setting it where it is lower or higher', async () => {
    const { projects, uri } = await world();
    const plan = planInstall({
      id: 'example.test/alpha',
      projectUris: [uri('a'), uri('b'), uri('e')],
      projects,
      version: 'v1.1.0',
    });

    assert.deepEqual(steps(plan), [
      ['example.test/a', 'get', 'example.test/alpha', 'v1.1.0'],
      ['example.test/b', 'get', 'example.test/alpha', 'v1.1.0'],
      ['example.test/e', 'get', 'example.test/alpha', 'v1.1.0'],
    ]);
    assert.deepEqual(plan.skipped, []);
  });

  it('leaves alone, naming each, a project that is on the version, excludes it, is vendored, lacks hashes or replaces it', async () => {
    const { projects, uri } = await world();
    const plan = planInstall({
      id: 'example.test/alpha',
      projectUris: [uri('a'), uri('b'), uri('d'), uri('f')],
      projects,
      version: 'v1.2.0',
    });

    assert.deepEqual(steps(plan), []);
    assertSkipped(plan, [
      ['example.test/a', /excludes v1\.2\.0/u],
      ['example.test/b', /already requires v1\.2\.0/u],
      ['example.test/d', /No go\.sum/u],
      ['example.test/f', /vendor/u],
    ]);

    const replaced = planInstall({
      id: 'example.test/replaced',
      projectUris: [uri('a')],
      projects,
      version: 'v1.1.0',
    });

    assert.match(skipped(replaced)[0]?.[1] ?? '', /replace/u);
  });

  it('says a project that is no longer in the workspace is not changed, and builds nothing for text that is not a module or version', async () => {
    const { projects, uri } = await world();

    assert.deepEqual(
      skipped(
        planInstall({
          id: 'example.test/alpha',
          projectUris: ['file:///gone/go.mod'],
          projects,
          version: 'v1.1.0',
        }),
      ),
      [[undefined, 'It is no longer in the workspace.']],
    );

    for (const [id, version] of [
      ['--exec=x', 'v1.0.0'],
      ['example.test/alpha', 'latest'],
      ['example.test/alpha', '-u'],
    ] as const) {
      const plan = planInstall({ id, projectUris: [uri('a')], projects, version });

      assert.deepEqual(plan.steps, []);
      assert.equal(plan.skipped.length, 1, `${id} ${version}`);
    }
  });
});

describe('planUninstall', () => {
  it('drops the requirement where there is one, even with no go.sum', async () => {
    const { projects, uri } = await world();
    const plan = planUninstall({
      id: 'example.test/alpha',
      projectUris: [uri('a'), uri('d'), uri('e')],
      projects,
    });

    assert.deepEqual(steps(plan), [
      ['example.test/a', 'drop', 'example.test/alpha', ''],
      ['example.test/d', 'drop', 'example.test/alpha', ''],
    ]);
    assertSkipped(plan, [['example.test/e', /does not require example\.test\/alpha directly/u]]);
  });

  it('refuses a vendored project and a replaced module', async () => {
    const { projects, uri } = await world();

    assert.match(
      skipped(
        planUninstall({ id: 'example.test/alpha', projectUris: [uri('f')], projects }),
      )[0]?.[1] ?? '',
      /vendor/u,
    );
    assert.match(
      skipped(
        planUninstall({ id: 'example.test/replaced', projectUris: [uri('a')], projects }),
      )[0]?.[1] ?? '',
      /replace/u,
    );
  });
});

describe('planUpdate', () => {
  it('gets the update version where there is one, and names why not where it is held', async () => {
    const { packages, projects, uri } = await world('1.24.7');
    const plan = planUpdate({
      ids: ['example.test/alpha', 'example.test/beta'],
      packages,
      projectUris: [uri('a'), uri('b'), uri('d'), uri('f')],
      projects,
    });

    assert.deepEqual(steps(plan), [['example.test/a', 'get', 'example.test/beta', 'v0.2.0']]);
    assertSkipped(plan, [
      ['example.test/a', /needs Go 1\.99/u],
      ['example.test/b', /needs Go 1\.99/u],
      ['example.test/d', /No go\.sum/u],
      ['example.test/f', /vendor/u],
    ]);
  });

  it('does not lower a requirement: an update only raises', async () => {
    const { packages, projects, uri } = await world();
    const plan = planUpdate({
      ids: ['example.test/alpha'],
      packages,
      projectUris: [uri('a')],
      projects,
    });

    assert.equal(plan.steps[0]?.direction, 'raise');
  });
});

describe('planUpdate, for a requirement pinned to a commit', () => {
  const pinnedWorld = async () => {
    const { projects } = await discoverProjects(
      memoryFiles({
        'p/go.mod':
          'module example.test/p\ngo 1.21\nrequire example.test/gamma v1.0.1-0.20230102030405-abcdef123456\n',
        'p/go.sum': SUM,
        'q/go.mod': 'module example.test/q\ngo 1.21\nrequire example.test/gamma v1.0.0\n',
        'q/go.sum': SUM,
      }),
    );
    const packages = buildInstalledPackages(
      projects,
      new Map<string, ModuleLookup>([
        [
          'example.test/gamma',
          {
            goLines: new Map(),
            retractions: [],
            status: 'found',
            times: new Map([['v1.3.0', '2023-07-01T00:00:00Z']]),
            versions: ['v1.3.0', 'v1.2.0', 'v1.0.0'],
          },
        ],
      ]),
    );
    const uri = (name: string) =>
      projects.find((p) => p.name === `example.test/${name}`)?.uri ?? '';

    return { packages, projects, uri };
  };

  it('moves it from its own row, together with the module’s other requirements', async () => {
    const { packages, projects, uri } = await pinnedWorld();
    const plan = planUpdate({
      ids: ['example.test/gamma'],
      packages,
      projectUris: [uri('p'), uri('q')],
      projects,
    });

    assert.deepEqual(steps(plan), [
      ['example.test/p', 'get', 'example.test/gamma', 'v1.3.0'],
      ['example.test/q', 'get', 'example.test/gamma', 'v1.3.0'],
    ]);
  });

  it('leaves it alone for Update all, and says so, but moves the rest of the module', async () => {
    const { packages, projects, uri } = await pinnedWorld();
    const plan = planUpdate({
      ids: ['example.test/gamma'],
      leavePinned: true,
      packages,
      projectUris: [uri('p'), uri('q')],
      projects,
    });

    assert.deepEqual(steps(plan), [['example.test/q', 'get', 'example.test/gamma', 'v1.3.0']]);
    assertSkipped(plan, [['example.test/p', /pinned to a commit.*its own Update/u]]);
  });
});

describe('planCreateLock', () => {
  it('runs go mod download all once for each project that has requirements and no go.sum', async () => {
    const { projects, uri } = await world();
    const plan = planCreateLock({
      projectUris: [uri('d'), uri('a'), uri('e'), uri('f')],
      projects,
    });

    assert.deepEqual(steps(plan), [['example.test/d', 'sum', '', '']]);
    assertSkipped(plan, [
      ['example.test/a', /already has a go\.sum/u],
      ['example.test/e', /no requirements/u],
      ['example.test/f', /vendor/u],
    ]);
  });

  it('runs it once for a go.work whose members both lack hashes, since one command writes go.work.sum', async () => {
    const { projects } = await discoverProjects(
      memoryFiles({
        'go.work': 'go 1.21\nuse (\n\t./x\n\t./y\n)\n',
        'x/go.mod': 'module example.test/x\nrequire example.test/alpha v1.0.0\n',
        'y/go.mod': 'module example.test/y\nrequire example.test/alpha v1.0.0\n',
      }),
    );
    const plan = planCreateLock({ projectUris: projects.map((project) => project.uri), projects });

    assert.equal(plan.steps.length, 1);
    assert.deepEqual(plan.skipped, []);
  });
});

describe('planConsolidate', () => {
  it('gets the highest recorded version in each project below it, and says why the others are left', async () => {
    const { packages, projects, uri } = await world();
    const plan = planConsolidate({
      ids: ['example.test/alpha'],
      packages,
      projectUris: [uri('a'), uri('b'), uri('c'), uri('d'), uri('f')],
      projects,
    });

    assert.deepEqual(steps(plan), [['example.test/c', 'get', 'example.test/alpha', 'v1.2.0']]);
    assert.equal(plan.steps[0]?.direction, 'raise');
    assertSkipped(plan, [
      ['example.test/a', /excludes v1\.2\.0/u],
      ['example.test/d', /No go\.sum/u],
      ['example.test/f', /vendor/u],
    ]);
  });

  it('names a module that is left out, and a module with nothing to align', async () => {
    const { packages, projects, uri } = await world();
    const plan = planConsolidate({
      ids: ['example.test/beta', 'example.test/missing'],
      packages,
      projectUris: [uri('a')],
      projects,
    });

    assert.deepEqual(plan.steps, []);
    assert.equal(plan.skipped.length, 2);
  });
});

describe('holds', () => {
  function held(
    packages: Awaited<ReturnType<typeof world>>['packages'],
    marks: Readonly<Record<string, 'here' | 'shared'>>,
  ) {
    return packages.map((entry) => ({
      ...entry,
      installs: entry.installs.map((install) => {
        const mark = marks[install.projectUri];
        return mark ? { ...install, held: mark } : install;
      }),
    }));
  }

  it('leaves a held requirement out of an update, saying it is held, and updates the rest', async () => {
    const { packages, projects, uri } = await world();
    const plan = planUpdate({
      ids: ['example.test/alpha'],
      packages: held(packages, { [uri('b')]: 'here', [uri('c')]: 'shared' }),
      projectUris: [uri('a'), uri('b'), uri('c')],
      projects,
    });

    assert.ok(steps(plan).every(([project]) => project === 'example.test/a'));
    assert.deepEqual(
      plan.skipped
        .filter((entry) => entry.project !== 'example.test/a')
        .map((entry) => [entry.project, /held/u.test(entry.reason)]),
      [
        ['example.test/b', true],
        ['example.test/c', true],
      ],
    );
    assert.match(
      plan.skipped.find((entry) => entry.project === 'example.test/c')?.reason ?? '',
      /go\.work/u,
    );
  });

  it('leaves a held requirement out of Consolidate, saying it is held', async () => {
    const { packages, projects, uri } = await world();
    const plan = planConsolidate({
      ids: ['example.test/alpha'],
      packages: held(packages, { [uri('c')]: 'here' }),
      projectUris: [uri('c')],
      projects,
    });

    assert.deepEqual(plan.steps, []);
    assertSkipped(plan, [['example.test/c', /^It is held/u]]);
  });

  it('holds, through the store, a module of the go.work that a held one shares', async () => {
    const { packages, projects, uri } = await world();
    const store = await storeHolding((name) => name, 'example.test/alpha', [uri('b')]);
    const work = { name: 'go.work', uri: 'file:///go.work' };
    const group = workspaceShareGroup(
      projects.map((project) =>
        [uri('b'), uri('c')].includes(project.uri) ? { ...project, workspace: work } : project,
      ),
    );
    const plan = planUpdate({
      ids: ['example.test/alpha'],
      packages: store.mark(packages, group),
      projectUris: [uri('c')],
      projects,
    });

    assert.deepEqual(plan.steps, []);
    assertSkipped(plan, [['example.test/c', /go\.work/u]]);
  });

  it('lets Install change a held requirement: a chosen version is an explicit choice', async () => {
    const { projects, uri } = await world();
    const plan = planInstall({
      id: 'example.test/alpha',
      projectUris: [uri('c')],
      projects,
      version: 'v1.2.0',
    });

    assert.deepEqual(steps(plan), [['example.test/c', 'get', 'example.test/alpha', 'v1.2.0']]);
  });
});
