import assert from 'node:assert/strict';

import { annotateInstalls, assessConsolidation } from '../extension/consolidation';
import { buildInstalledPackages } from '../extension/installedPackages';
import type { DependencyReference, PackageInstall, ProjectSummary } from '../shared/model';

function install(
  project: string,
  requirement: string,
  extra: Partial<PackageInstall> = {},
): PackageInstall {
  return {
    informational: [],
    inherited: false,
    key: 'rand',
    kind: 'runtime',
    optional: false,
    projectName: project,
    projectUri: `file:///work/${project}/Cargo.toml`,
    requirement,
    source: 'registry',
    vulnerabilities: [],
    yanked: false,
    ...extra,
  };
}

describe('assessConsolidation', () => {
  it('has nothing to say for one declaration, or for requirements that mean the same', () => {
    assert.equal(assessConsolidation([install('a', '0.8')]), undefined);
    assert.equal(assessConsolidation([install('a', '0.8'), install('b', '^0.8')]), undefined);
    assert.equal(assessConsolidation([install('a', '1'), install('b', '^1.0.0')]), undefined);
  });

  it('aims at the requirement with the highest floor, and the widest ceiling when floors tie', () => {
    assert.deepEqual(assessConsolidation([install('a', '0.8'), install('b', '0.9')]), {
      kind: 'needed',
      requirement: '0.9',
    });
    assert.deepEqual(
      assessConsolidation([install('a', '1.2'), install('b', '1.2.3'), install('c', '1')]),
      {
        kind: 'needed',
        requirement: '1.2.3',
      },
    );
    assert.deepEqual(assessConsolidation([install('a', '~1.2'), install('b', '^1.2')]), {
      kind: 'needed',
      requirement: '^1.2',
    });
  });

  it('keeps the first project’s own spelling on a full tie, so the choice does not depend on order of equals', () => {
    assert.deepEqual(
      assessConsolidation([install('a', '=1.2.3'), install('b', '=1.2.3'), install('c', '1.2.0')]),
      {
        kind: 'needed',
        requirement: '=1.2.3',
      },
    );
  });

  it('leaves a crate out, with the reason, when it cannot be compared or written', () => {
    const odd = assessConsolidation([install('a', '>=1.0, <2'), install('b', '1.5')]);
    const wildcard = assessConsolidation([install('a', '1.*'), install('b', '1.5')]);
    const local = assessConsolidation([install('a', '1', { source: 'path' }), install('b', '2')]);
    const other = assessConsolidation([
      install('a', '1', {
        requirementBlockedReason: 'From the registry `private`.',
        skippedReason: undefined,
      } as never),
      install('b', '2'),
    ]);

    assert.equal(odd?.kind, 'unavailable');
    assert.match(
      odd?.kind === 'unavailable' ? odd.reason : '',
      />=1\.0, <2 in a cannot be compared or written/u,
    );
    assert.match(wildcard?.kind === 'unavailable' ? wildcard.reason : '', /1\.\* in a/u);
    assert.match(local?.kind === 'unavailable' ? local.reason : '', /path or git dependency in a/u);
    assert.equal(
      other?.kind,
      'needed',
      'a registry is the install’s own business, not the comparison’s',
    );
  });

  it('leaves out a crate declared from different registries, which are different crates', () => {
    const answer = assessConsolidation([
      install('a', '1'),
      install('b', '2', { registry: 'private' }),
    ]);

    assert.equal(answer?.kind, 'unavailable');
    assert.match(answer?.kind === 'unavailable' ? answer.reason : '', /different registries/u);
    assert.equal(
      assessConsolidation([
        install('a', '1', { registry: 'private' }),
        install('b', '2', { registry: 'private' }),
      ])?.kind,
      'needed',
    );
  });

  it('counts a workspace’s own table once, through the members that inherit it', () => {
    const entries = [
      install('root', '1', { kind: 'workspace' }),
      install('a', '1', { inherited: true }),
      install('b', '1.2'),
    ];

    assert.deepEqual(assessConsolidation(entries), { kind: 'needed', requirement: '1.2' });
    assert.equal(
      assessConsolidation([
        install('root', '1', { kind: 'workspace' }),
        install('a', '1', { inherited: true }),
      ]),
      undefined,
    );
  });
});

describe('annotateInstalls', () => {
  it('moves what differs from the target, leaves what already matches, and holds what a move would downgrade', () => {
    const installs = [
      install('a', '0.8', { baseline: '0.8.5' }),
      install('b', '0.9', { baseline: '0.9.1' }),
      install('c', '^0.9.0'),
      install('d', '~0.7', { baseline: '0.7.3' }),
      install('e', '1', { baseline: '1.2.0' }),
    ];
    const consolidation = assessConsolidation(installs);
    const marked = annotateInstalls(installs, consolidation);

    assert.deepEqual(consolidation, { kind: 'needed', requirement: '1' });
    assert.deepEqual(
      marked.map((entry) => entry.consolidation?.kind),
      ['move', 'move', 'move', 'move', undefined],
    );
  });

  it('holds an install locked above what the target allows, and says so', () => {
    const installs = [install('a', '0.8', { baseline: '0.8.9' }), install('b', '=0.8.1')];
    const consolidation = assessConsolidation(installs);

    assert.deepEqual(consolidation, { kind: 'needed', requirement: '=0.8.1' });
    assert.match(
      annotateInstalls(installs, consolidation)[0]?.consolidation?.kind === 'hold' ? 'hold' : '',
      /hold/u,
    );

    const held = annotateInstalls(
      [install('a', '1.4', { baseline: '1.4.2' }), install('b', '~1.3', { baseline: '1.3.9' })],
      { kind: 'needed', requirement: '~1.3' },
    );

    assert.equal(held[0]?.consolidation?.kind, 'hold');
    assert.match(
      held[0]?.consolidation?.kind === 'hold' ? held[0].consolidation.reason : '',
      /locked at 1\.4\.2, which ~1\.3 does not allow, so consolidating would downgrade it/u,
    );
    assert.equal(held[1]?.consolidation, undefined);
  });

  it('marks nothing when there is nothing to align or the crate is left out', () => {
    const installs = [install('a', '1'), install('b', '1.5')];

    assert.deepEqual(annotateInstalls(installs, undefined), installs);
    assert.deepEqual(annotateInstalls(installs, { kind: 'unavailable', reason: 'x' }), installs);
  });

  it('does not mark the workspace’s own table, which no Cargo command changes', () => {
    const [root] = annotateInstalls(
      [install('root', '1', { kind: 'workspace' }), install('a', '1.2')],
      { kind: 'needed', requirement: '1.2' },
    );

    assert.equal(root?.consolidation, undefined);
  });
});

describe('buildInstalledPackages, consolidation', () => {
  const project = (name: string, packages: DependencyReference[]): ProjectSummary => ({
    lock: { kind: 'read', relativePath: 'Cargo.lock', version: 4 },
    name,
    notes: [],
    packages,
    relativePath: `${name}/Cargo.toml`,
    uri: `file:///work/${name}/Cargo.toml`,
  });
  const dependency = (requirement: string, baseline: string): DependencyReference => ({
    baseline,
    inherited: false,
    key: 'rand',
    kind: 'runtime',
    name: 'rand',
    optional: false,
    requirement,
    source: 'registry',
  });

  it('puts what the host decided on the crate and on each of its installs', () => {
    const [rand] = buildInstalledPackages(
      [project('a', [dependency('0.8', '0.8.5')]), project('b', [dependency('0.9', '0.9.1')])],
      new Map(),
      new Map(),
      false,
    );

    assert.deepEqual(rand?.consolidation, { kind: 'needed', requirement: '0.9' });
    assert.deepEqual(
      rand?.installs.map((entry) => entry.consolidation),
      [{ kind: 'move', requirement: '0.9' }, undefined],
    );
  });
});
