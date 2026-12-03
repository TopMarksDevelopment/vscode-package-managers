import assert from 'node:assert/strict';

import { REQUIREMENTS_READ_ONLY } from '../extension/changeGuards';
import { found, installOf, listOf, project, reference } from './support/changes';

describe('consolidation', () => {
  it('is not needed for one version, for one project, or for what has no version', () => {
    const same = listOf([
      project('a', [reference('alpha', '>=1', '1.0.0')]),
      project('b', [reference('Alpha', '==1.0.0', '1.0.0')]),
      project('c', [reference('alpha', '>=1', undefined)]),
      project('d', [reference('alpha', undefined, '9.0.0', { source: 'local' })]),
    ]);

    assert.equal(same[0]?.consolidation, undefined);
    assert.ok(same[0]?.installs.every((install) => install.consolidation === undefined));
  });

  it('aims at the highest version any project has, compared as PEP 440 orders them', () => {
    const list = listOf([
      project('a', [reference('alpha', '>=1', '1.10.0')]),
      project('b', [reference('alpha', '>=1', '1.9.0')]),
      project('c', [reference('alpha', '>=1', '1.10.0rc1')]),
    ]);

    assert.deepEqual(list[0]?.consolidation, { kind: 'needed', version: '1.10.0' });
    assert.deepEqual(
      list[0]?.installs.map((install) => install.consolidation),
      [undefined, { kind: 'move', version: '1.10.0' }, { kind: 'move', version: '1.10.0' }],
    );
  });

  it('leaves a package out when a version cannot be ordered', () => {
    const list = listOf([
      project('a', [reference('alpha', '>=1', '1.0.0')]),
      project('b', [reference('alpha', '>=1', 'banana')]),
    ]);

    assert.deepEqual(list[0]?.consolidation, {
      kind: 'unavailable',
      reason: 'Its version in b is not one that can be ordered.',
    });
  });

  it('holds a range that does not allow the target, and never offers to rewrite it', () => {
    const list = listOf([
      project('high', [reference('alpha', '>=2', '2.0.0')]),
      project('low', [reference('alpha', '>=1,<2', '1.0.0')]),
      project('pin', [reference('alpha', '==1.0.0', '1.0.0')]),
      project('odd', [reference('alpha', '>=banana', '1.0.0')]),
    ]);

    assert.match(
      (installOf(list, 'alpha', 'low')?.consolidation as { reason: string }).reason,
      /low requires >=1,<2, which does not allow 2\.0\.0, and a range is never rewritten/u,
    );
    assert.deepEqual(installOf(list, 'alpha', 'pin')?.consolidation, {
      kind: 'move',
      version: '2.0.0',
    });
    assert.equal(installOf(list, 'alpha', 'odd')?.consolidation?.kind, 'hold');
  });

  it('holds what cannot be changed: a requirements file, a blocked project, a guarded pin', () => {
    const list = listOf([
      project('high', [reference('alpha', '>=1', '2.0.0')]),
      project('pins.txt', [reference('alpha', '==1.0.0', '1.0.0', { table: 'requirements' })], {
        changeBlockedReason: REQUIREMENTS_READ_ONLY,
        kind: 'requirements',
      }),
      project('marked', [
        reference('alpha', '==1.0.0', '1.0.0', { requirementBlockedReason: 'It has a marker.' }),
      ]),
    ]);

    assert.deepEqual(installOf(list, 'alpha', 'pins.txt')?.consolidation, {
      kind: 'hold',
      reason: REQUIREMENTS_READ_ONLY,
    });
    assert.deepEqual(installOf(list, 'alpha', 'marked')?.consolidation, {
      kind: 'hold',
      reason: 'It has a marker.',
    });
  });

  it('lets a requirements file’s pin be the target the others move to', () => {
    const list = listOf([
      project('pins.txt', [reference('alpha', '==2.0.0', '2.0.0', { table: 'requirements' })], {
        changeBlockedReason: REQUIREMENTS_READ_ONLY,
        kind: 'requirements',
      }),
      project('app', [reference('alpha', '>=1', '1.0.0')]),
    ]);

    assert.deepEqual(installOf(list, 'alpha', 'app')?.consolidation, {
      kind: 'move',
      version: '2.0.0',
    });
  });

  it('holds a Poetry range unless the target is the one version Poetry would lock', () => {
    const poetry = {
      lock: { kind: 'read', relativePath: 'p/poetry.lock' },
      tool: 'poetry',
    } as const;
    const projects = [
      project('high', [reference('alpha', '>=1', '1.1.0')]),
      project(
        'poet',
        [reference('alpha', '^1.0', '1.0.0', { syntax: 'poetry', table: 'poetry' })],
        poetry,
      ),
    ];
    const held = listOf(projects, { alpha: found('1.2.0', '1.1.0', '1.0.0') });
    const moved = listOf(projects, { alpha: found('1.1.0', '1.0.0') });
    const unknown = listOf(projects);

    assert.match(
      (installOf(held, 'alpha', 'poet')?.consolidation as { reason: string }).reason,
      /Poetry cannot be told which version to lock.*not to 1\.1\.0/u,
    );
    assert.deepEqual(installOf(moved, 'alpha', 'poet')?.consolidation, {
      kind: 'move',
      version: '1.1.0',
    });
    assert.equal(installOf(unknown, 'alpha', 'poet')?.consolidation?.kind, 'hold');
  });

  it('moves nothing to a version the index has yanked', () => {
    const list = listOf(
      [
        project('high', [reference('alpha', '>=1', '2.0.0')]),
        project('low', [reference('alpha', '>=1', '1.0.0')]),
      ],
      {
        alpha: {
          status: 'found',
          truncated: false,
          versions: [
            { version: '2.0.0', wheel: true, yanked: true },
            { version: '1.0.0', wheel: true, yanked: false },
          ],
        },
      },
    );

    assert.match(
      (installOf(list, 'alpha', 'low')?.consolidation as { reason: string }).reason,
      /2\.0\.0 is yanked/u,
    );
  });
});
