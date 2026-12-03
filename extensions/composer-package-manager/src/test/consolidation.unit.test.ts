import assert from 'node:assert/strict';

import { annotateInstalls, assessConsolidation } from '../extension/consolidation';
import type { PackageInstall } from '../shared/model';

function install(
  projectName: string,
  constraint: string,
  overrides: Partial<PackageInstall> = {},
): PackageInstall {
  return {
    constraint,
    kind: 'runtime',
    local: false,
    projectName,
    projectUri: `file:///${projectName}/composer.json`,
    vulnerabilities: [],
    ...overrides,
  };
}

describe('assessConsolidation', () => {
  it('has nothing to say about a package in one project, or when every project agrees', () => {
    assert.equal(assessConsolidation([install('app', '^1.6')]), undefined);
    assert.equal(assessConsolidation([install('app', '^1.6'), install('lib', '^1.6')]), undefined);
  });

  it('reads ^1.6 and ~1.6 as agreeing, and ~1.6.0 as a difference', () => {
    assert.equal(assessConsolidation([install('app', '^1.6'), install('lib', '~1.6')]), undefined);
    assert.deepEqual(assessConsolidation([install('app', '~1.6'), install('lib', '~1.6.0')]), {
      constraint: '~1.6',
      kind: 'needed',
    });
  });

  it('chooses the constraint with the highest lower bound, and says it as that project wrote it', () => {
    assert.deepEqual(
      assessConsolidation([
        install('app', '^1.2'),
        install('lib', '^1.6'),
        install('tool', '~1.4.0'),
      ]),
      { constraint: '^1.6', kind: 'needed' },
    );
    assert.deepEqual(
      assessConsolidation([install('app', '^2.0'), install('lib', '^1.6'), install('tool', '*')]),
      { constraint: '^2.0', kind: 'needed' },
    );
  });

  it('prefers the widest upper bound when two floors tie, so no project is held below where it was', () => {
    assert.deepEqual(assessConsolidation([install('app', '~1.6.0'), install('lib', '^1.6')]), {
      constraint: '^1.6',
      kind: 'needed',
    });
    assert.deepEqual(assessConsolidation([install('lib', '^1.6'), install('app', '~1.6.0')]), {
      constraint: '^1.6',
      kind: 'needed',
    });
  });

  it('takes the first spelling when ranges are the same, so the choice never depends on luck', () => {
    assert.deepEqual(
      assessConsolidation([
        install('app', '~1.6'),
        install('lib', '^1.6'),
        install('tool', '^1.2'),
      ]),
      { constraint: '~1.6', kind: 'needed' },
    );
  });

  it('orders an exact release above a caret that starts at the same number', () => {
    assert.deepEqual(assessConsolidation([install('app', '^1.2'), install('lib', '1.2.3')]), {
      constraint: '1.2.3',
      kind: 'needed',
    });
  });

  it('leaves out and names a package with a constraint it would not write, rather than guess', () => {
    const unavailable = assessConsolidation([
      install('app', '^7.4 || ^8.0'),
      install('lib', '^8.1'),
      install('tool', 'dev-main'),
      install('plain', '>=8.0 <9.0'),
    ]);

    assert.equal(unavailable?.kind, 'unavailable');
    assert.match(
      unavailable?.kind === 'unavailable' ? unavailable.reason : '',
      /\^7\.4 \|\| \^8\.0 in app/u,
    );
    assert.match(
      unavailable?.kind === 'unavailable' ? unavailable.reason : '',
      /dev-main in tool/u,
    );
    assert.match(
      unavailable?.kind === 'unavailable' ? unavailable.reason : '',
      />=8\.0 <9\.0 in plain/u,
    );
    assert.doesNotMatch(
      unavailable?.kind === 'unavailable' ? unavailable.reason : '',
      /\^8\.1 in lib/u,
    );
  });

  it('is unavailable even when the readable constraints already agree, because the others are unknown', () => {
    assert.equal(
      assessConsolidation([install('app', '^1.6'), install('lib', '^1.0 || ^2.0')])?.kind,
      'unavailable',
    );
  });

  it('leaves out a package that is a local path package in any project', () => {
    const unavailable = assessConsolidation([
      install('app', '^1.6'),
      install('lib', '*', { local: true }),
    ]);

    assert.equal(unavailable?.kind, 'unavailable');
    assert.match(
      unavailable?.kind === 'unavailable' ? unavailable.reason : '',
      /local path package in lib/u,
    );
  });

  it('is not misled by a constraint nothing can satisfy or one that only looks like a version', () => {
    for (const odd of ['>=2.0 <1.0', '^1.0@dev', '1.x-dev', '', 'foo']) {
      assert.equal(
        assessConsolidation([install('app', '^1.6'), install('lib', odd)])?.kind,
        'unavailable',
        odd,
      );
    }
  });
});

describe('annotateInstalls', () => {
  const needed = { constraint: '^1.6', kind: 'needed' } as const;
  const of = (...installs: PackageInstall[]) => annotateInstalls(installs, needed);

  it('marks each install that differs from the target as one to move, and leaves the others', () => {
    const [app, lib, tilde] = of(
      install('app', '^1.2'),
      install('lib', '^1.6'),
      install('tilde', '~1.6'),
    );

    assert.deepEqual(app?.consolidation, { constraint: '^1.6', kind: 'move' });
    assert.equal(lib?.consolidation, undefined);
    assert.equal(tilde?.consolidation, undefined);
  });

  it('marks an install held, with the reason, when its lock is above what the target allows', () => {
    const [held] = annotateInstalls(
      [install('app', '^1.2', { baseline: '1.9.0', locked: '1.9.0' })],
      { constraint: '~1.8.0', kind: 'needed' },
    );

    assert.deepEqual(held?.consolidation, {
      kind: 'hold',
      reason:
        'It is locked at 1.9.0, which ~1.8.0 does not allow, so consolidating would downgrade it.',
    });
  });

  it('moves an install whose lock is below the target or that has no lock', () => {
    const [below, bare] = of(
      install('app', '^1.2', { baseline: '1.2.0', locked: '1.2.0' }),
      install('lib', '^1.0'),
    );

    assert.equal(below?.consolidation?.kind, 'move');
    assert.equal(bare?.consolidation?.kind, 'move');
  });

  it('marks nothing when there is nothing to consolidate, or the package is left out', () => {
    for (const consolidation of [undefined, { kind: 'unavailable', reason: 'No.' } as const]) {
      assert.ok(
        annotateInstalls([install('app', '^1.2')], consolidation).every(
          (entry) => entry.consolidation === undefined,
        ),
      );
    }
  });
});
