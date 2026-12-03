import assert from 'node:assert/strict';

import { annotateInstalls, assessConsolidation } from '../extension/consolidation';
import type { PackageInstall } from '../shared/model';

const install = (project: string, baseline: string, extra: Partial<PackageInstall> = {}) =>
  ({
    baseline,
    checksum: 'recorded',
    line: 3,
    projectName: project,
    projectUri: `file:///${project}/go.mod`,
    pseudo: false,
    retracted: false,
    vulnerabilities: [],
    ...extra,
  }) satisfies PackageInstall;

describe('assessConsolidation', () => {
  it('has nothing to do for one project, or for projects that agree', () => {
    assert.equal(assessConsolidation([install('a', 'v1.2.0')]), undefined);
    assert.equal(assessConsolidation([install('a', 'v1.2.0'), install('b', 'v1.2.0')]), undefined);
  });

  it('takes the highest recorded version as the target, ordered as Go orders versions', () => {
    assert.deepEqual(
      assessConsolidation([
        install('a', 'v1.9.0'),
        install('b', 'v1.10.0'),
        install('c', 'v1.10.0-rc.1'),
      ]),
      { kind: 'needed', version: 'v1.10.0' },
    );
    assert.deepEqual(
      assessConsolidation([install('a', 'v2.0.0+incompatible'), install('b', 'v1.4.0')]),
      { kind: 'needed', version: 'v2.0.0+incompatible' },
    );
  });

  it('leaves a module out, with the reason, when a pseudo-version cannot be ordered against a release', () => {
    const result = assessConsolidation([
      install('a', 'v0.0.0-20240102030405-abcdef123456', { pseudo: true }),
      install('b', 'v1.0.0'),
    ]);

    assert.equal(result?.kind, 'unavailable');
    assert.match(result?.kind === 'unavailable' ? result.reason : '', /pseudo-version.* a\b/u);
  });

  it('does not count a project that replaces the module: what it builds is not the version', () => {
    assert.equal(
      assessConsolidation([install('a', 'v1.0.0'), install('b', 'v9.0.0', { replaced: 'folder' })]),
      undefined,
    );
  });
});

describe('annotateInstalls', () => {
  it('marks only what is lower than the target to move to it', () => {
    const marked = annotateInstalls(
      [install('a', 'v1.0.0'), install('b', 'v1.2.0'), install('c', 'v1.1.0')],
      { kind: 'needed', version: 'v1.2.0' },
    );

    assert.deepEqual(
      marked.map((entry) => entry.consolidation),
      [{ kind: 'move', version: 'v1.2.0' }, undefined, { kind: 'move', version: 'v1.2.0' }],
    );
  });

  it('holds a project that excludes the target, or whose target is retracted, and says why', () => {
    const marked = annotateInstalls(
      [
        install('a', 'v1.0.0', { excluded: ['v1.2.0'] }),
        install('b', 'v1.2.0', { retracted: true }),
        install('c', 'v1.1.0'),
      ],
      { kind: 'needed', version: 'v1.2.0' },
    );

    assert.match(
      marked[0]?.consolidation?.kind === 'hold' ? marked[0].consolidation.reason : '',
      /excludes v1\.2\.0/u,
    );
    assert.match(
      marked[2]?.consolidation?.kind === 'hold' ? marked[2].consolidation.reason : '',
      /retracted/u,
    );
  });

  it('marks nothing when the module is left out, and never marks a project that replaces it', () => {
    const installs = [install('a', 'v1.0.0'), install('b', 'v1.2.0', { replaced: 'module' })];

    assert.deepEqual(annotateInstalls(installs, undefined), installs);
    assert.deepEqual(
      annotateInstalls(installs, { kind: 'unavailable', reason: 'x' }).map(
        (entry) => entry.consolidation,
      ),
      [undefined, undefined],
    );
    assert.equal(
      annotateInstalls(installs, { kind: 'needed', version: 'v1.2.0' })[1]?.consolidation,
      undefined,
    );
  });
});
