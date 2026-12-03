import assert from 'node:assert/strict';

import { planInstall } from '../extension/installPlan';
import type { DependencyKind, ProjectSummary } from '../shared/model';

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
