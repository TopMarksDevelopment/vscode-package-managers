import assert from 'node:assert/strict';

import { changeTitle, planConsolidation, planInstall, planUpdates } from '../extension/installPlan';
import type {
  DependencyKind,
  InstalledPackage,
  PackageInstall,
  ProjectSummary,
} from '../shared/model';

function project(name: string, declares: DependencyKind | undefined): ProjectSummary {
  return {
    manager: 'npm',
    managerSource: 'lockfile',
    name,
    packages: declares ? [{ kind: declares, name: 'left-pad', range: '^1.0.0' }] : [],
    relativePath: `${name}/package.json`,
    uri: `file:///${name}/package.json`,
  };
}

const request = { id: 'left-pad', version: '1.3.0' };

describe('planInstall', () => {
  it('puts a package no project declares in dependencies unless a section is chosen', () => {
    const { plan, skipped } = planInstall({ ...request, projects: [project('web', undefined)] });

    assert.deepEqual(
      plan.map((entry) => entry.change),
      [{ kind: 'runtime', name: 'left-pad', type: 'add', version: '1.3.0' }],
    );
    assert.deepEqual(skipped, []);
  });

  it('puts it in the chosen section for a project that does not declare it', () => {
    for (const kind of ['development', 'optional'] as const) {
      const { plan } = planInstall({ ...request, kind, projects: [project('web', undefined)] });

      assert.equal(plan[0]?.change.type === 'add' ? plan[0].change.kind : undefined, kind);
    }
  });

  it('keeps the section a project declares the package in', () => {
    const { plan } = planInstall({
      ...request,
      projects: [project('a', 'development'), project('b', 'optional'), project('c', 'runtime')],
    });

    assert.deepEqual(
      plan.map((entry) => (entry.change.type === 'add' ? entry.change.kind : undefined)),
      ['development', 'optional', 'runtime'],
    );
  });

  it('leaves out a project that declares the package when a section is asked for, and says why', () => {
    const declaring = project('api', 'runtime');
    const { plan, skipped } = planInstall({
      ...request,
      kind: 'development',
      projects: [declaring, project('web', undefined)],
    });

    assert.deepEqual(
      plan.map((entry) => entry.project.name),
      ['web'],
    );
    assert.equal(skipped.length, 1);
    assert.equal(skipped[0]?.project, declaring);
    assert.match(skipped[0]?.reason ?? '', /already declared in api.*Remove it first/u);
  });

  it('does not move a peer dependency to another section either', () => {
    const { plan, skipped } = planInstall({
      ...request,
      kind: 'optional',
      projects: [project('lib', 'peer')],
    });

    assert.deepEqual(plan, []);
    assert.equal(skipped.length, 1);
  });
});

describe('planUpdates and planConsolidation', () => {
  const web = project('web', 'runtime');
  const api = project('api', 'development');
  const tools = project('tools', 'runtime');

  function install(where: ProjectSummary, overrides: Partial<PackageInstall> = {}): PackageInstall {
    return {
      baseline: '1.0.0',
      declaredVersion: '1.0.0',
      kind: 'runtime',
      projectName: where.name,
      projectUri: where.uri,
      range: '^1.0.0',
      updateVersion: '1.3.0',
      vulnerabilities: [],
      ...overrides,
    };
  }

  function withoutUpdate(value: PackageInstall): PackageInstall {
    const { updateVersion: _updateVersion, ...rest } = value;
    return rest;
  }

  function installed(id: string, installs: PackageInstall[]): InstalledPackage {
    return {
      consolidationNeeded: true,
      consolidationVersion: '1.2.0',
      id,
      installs,
      lookup: 'found',
      ranges: [],
    };
  }

  const packages = [
    installed('left-pad', [install(web), install(api, { kind: 'development' }), install(tools)]),
    installed('right-pad', [install(web)]),
  ];

  function where(plan: ReturnType<typeof planUpdates>): string[] {
    return plan.map((entry) => `${entry.project.name}:${entry.change.name}`);
  }

  it('updates only the chosen projects, whatever else declares the package', () => {
    // The rc1 bug: with one project picked, Update all changed every project.
    assert.deepEqual(where(planUpdates({ ids: ['left-pad'], packages, projects: [api] })), [
      'api:left-pad',
    ]);
    assert.deepEqual(
      planUpdates({ ids: ['left-pad'], packages, projects: [api] }).map((entry) => entry.change),
      [{ kind: 'development', name: 'left-pad', type: 'add', version: '1.3.0' }],
    );
  });

  it('updates every chosen project and only the named packages', () => {
    assert.deepEqual(
      where(planUpdates({ ids: ['left-pad'], packages, projects: [web, api, tools] })),
      ['web:left-pad', 'api:left-pad', 'tools:left-pad'],
    );
    assert.deepEqual(where(planUpdates({ ids: ['right-pad'], packages, projects: [web, api] })), [
      'web:right-pad',
    ]);
  });

  it('changes nothing when no chosen project declares the package', () => {
    assert.deepEqual(planUpdates({ ids: ['right-pad'], packages, projects: [api, tools] }), []);
    assert.deepEqual(planUpdates({ ids: ['right-pad'], packages, projects: [] }), []);
  });

  it('leaves peer dependencies and installs with no update alone', () => {
    const odd = [
      installed('left-pad', [install(web, { kind: 'peer' }), withoutUpdate(install(api))]),
    ];

    assert.deepEqual(planUpdates({ ids: ['left-pad'], packages: odd, projects: [web, api] }), []);
  });

  it('consolidates only the chosen projects onto the workspace target', () => {
    const plan = planConsolidation({ ids: ['left-pad'], packages, projects: [tools] });

    assert.deepEqual(where(plan), ['tools:left-pad']);
    assert.deepEqual(plan[0]?.change, {
      kind: 'runtime',
      name: 'left-pad',
      type: 'add',
      version: '1.2.0',
    });
  });

  it('does not consolidate a project whose engines.vscode is below the target', () => {
    const odd = [
      installed('left-pad', [
        install(web),
        install(api, { consolidateBlockedReason: 'Needs a later VS Code.' }),
      ]),
    ];

    assert.deepEqual(
      where(planConsolidation({ ids: ['left-pad'], packages: odd, projects: [web, api] })),
      ['web:left-pad'],
    );
  });

  it('does not consolidate a project already on the target, blocked or a peer', () => {
    const odd = [
      installed('left-pad', [
        install(web, { declaredVersion: '1.2.0' }),
        install(api, { updateBlockedReason: 'Blocked.' }),
        install(tools, { kind: 'peer' }),
      ]),
    ];

    assert.deepEqual(
      planConsolidation({ ids: ['left-pad'], packages: odd, projects: [web, api, tools] }),
      [],
    );
  });
});

describe('changeTitle', () => {
  const web = project('web', 'runtime');
  const api = project('api', 'runtime');

  function change(name: string, where: ProjectSummary) {
    return {
      change: { kind: 'runtime' as const, name, type: 'add' as const, version: '2.0.0' },
      project: where,
    };
  }

  it('names what the plan changes, not what was asked for', () => {
    assert.equal(
      changeTitle('Updating', [change('left-pad', web), change('left-pad', api)]),
      'Updating left-pad',
    );
    assert.equal(
      changeTitle('Consolidating', [change('left-pad', web), change('react', api)]),
      'Consolidating 2 packages',
    );
  });
});
