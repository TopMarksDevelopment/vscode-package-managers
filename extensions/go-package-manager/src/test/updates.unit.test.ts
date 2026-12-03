import assert from 'node:assert/strict';

import { findPinnedUpdate, findUpdate, isRetracted } from '../extension/updates';

const VERSIONS = ['v1.4.0-rc.1', 'v1.3.0', 'v1.2.1', 'v1.2.0', 'v1.1.0', 'v1.0.0'];
const base = {
  goLines: new Map<string, string>(),
  includePrerelease: false,
  retractions: [],
  versions: VERSIONS,
};

describe('findUpdate', () => {
  it('offers the highest release above the baseline, and no pre-release unless asked for', () => {
    assert.equal(findUpdate({ ...base, baseline: 'v1.0.0' })?.version, 'v1.3.0');
    assert.equal(
      findUpdate({ ...base, baseline: 'v1.0.0', includePrerelease: true })?.version,
      'v1.4.0-rc.1',
    );
  });

  it('offers a pre-release when the baseline is one, as it is already on that road', () => {
    assert.equal(findUpdate({ ...base, baseline: 'v1.3.0-rc.1' })?.version, 'v1.4.0-rc.1');
  });

  it('offers nothing when the baseline is the highest allowed, or higher than any listed', () => {
    assert.equal(findUpdate({ ...base, baseline: 'v1.3.0' }), undefined);
    assert.equal(findUpdate({ ...base, baseline: 'v2.0.0' }), undefined);
    assert.equal(findUpdate({ ...base, baseline: 'v1.3.0+incompatible' }), undefined);
  });

  it('never offers a retracted version, a version the project excludes, or one go.mod cannot hold', () => {
    assert.equal(
      findUpdate({ ...base, baseline: 'v1.0.0', retractions: [{ high: 'v1.3.0', low: 'v1.3.0' }] })
        ?.version,
      'v1.2.1',
    );
    assert.equal(
      findUpdate({ ...base, baseline: 'v1.0.0', retractions: [{ high: 'v1.3.0', low: 'v1.2.1' }] })
        ?.version,
      'v1.2.0',
    );
    assert.equal(
      findUpdate({ ...base, baseline: 'v1.0.0', excluded: new Set(['v1.3.0', 'v1.2.1']) })?.version,
      'v1.2.0',
    );
  });

  it('leaves a pseudo-version to findPinnedUpdate, which compares a commit by its time', () => {
    assert.equal(
      findUpdate({ ...base, baseline: 'v0.0.0-20240102030405-abcdef123456' }),
      undefined,
    );
    assert.equal(
      findUpdate({ ...base, baseline: 'v1.2.4-0.20240102030405-abcdef123456' }),
      undefined,
    );
  });

  it('gives nothing for text that is not a version', () => {
    assert.equal(findUpdate({ ...base, baseline: 'latest' }), undefined);
    assert.equal(findUpdate({ ...base, baseline: '' }), undefined);
  });

  it('says when the update raises the go line, and when the project has none to raise', () => {
    const goLines = new Map([['v1.3.0', '1.23']]);

    assert.equal(
      findUpdate({ ...base, baseline: 'v1.0.0', goLines, projectGo: '1.21' })?.note,
      'It raises the go line of go.mod from 1.21 to 1.23, and Go adds a toolchain line.',
    );
    assert.equal(
      findUpdate({ ...base, baseline: 'v1.0.0', goLines, projectGo: '1.23.0' })?.note,
      undefined,
    );
    assert.equal(
      findUpdate({ ...base, baseline: 'v1.0.0', goLines, projectGo: '1.24' })?.note,
      undefined,
    );
    assert.equal(findUpdate({ ...base, baseline: 'v1.0.0', goLines })?.note, undefined);
  });

  it('ignores a go line that is not one rather than comparing it', () => {
    const goLines = new Map([['v1.3.0', 'banana']]);

    assert.equal(
      findUpdate({ ...base, baseline: 'v1.0.0', goLines, projectGo: '1.21' })?.note,
      undefined,
    );
  });

  it('reads a very long list quickly', () => {
    const versions = Array.from({ length: 1000 }, (_, index) => `v1.${String(1000 - index)}.0`);
    const started = Date.now();

    for (let count = 0; count < 200; count++) {
      findUpdate({ ...base, baseline: 'v1.0.0', versions });
    }

    assert.ok(Date.now() - started < 3000);
  });
});

describe('isRetracted', () => {
  it('is whether a version is within a retracted range, ends included', () => {
    const ranges = [
      { high: 'v1.5.0', low: 'v1.4.0' },
      { high: 'v1.0.0', low: 'v1.0.0' },
    ];

    for (const [version, answer] of [
      ['v1.0.0', true],
      ['v1.0.1', false],
      ['v1.4.0', true],
      ['v1.4.5', true],
      ['v1.5.0', true],
      ['v1.5.1', false],
      ['v1.4.0-rc.1', false],
      ['v0.9.0', false],
    ] as const) {
      assert.equal(isRetracted(version, ranges), answer, version);
    }
  });
});

/**
 * A pseudo-version names a commit, so Go does not take "higher by version" alone: seen with Go
 * 1.24.7 (`go list -m -u`), it offers the highest release only if that release was made at or after
 * the commit. These cases are Go's own answers; `pinnedUpdateReal.unit.test.ts` asks Go for them.
 */
describe('findPinnedUpdate', () => {
  // v1.3.0 is the highest release, made at 2023-07-01T00:00:00Z.
  const times = new Map([
    ['v1.3.0', '2023-07-01T00:00:00Z'],
    ['v1.2.1', '2023-06-01T00:00:00Z'],
    ['v1.4.0-rc.1', '2023-08-01T00:00:00Z'],
  ]);
  const pinned = { ...base, releaseTimes: times };
  const updateOf = (baseline: string, extra: object = {}): string | undefined => {
    const answer = findPinnedUpdate({ ...pinned, baseline, ...extra });

    return answer.kind === 'update' ? answer.update.version : undefined;
  };

  it('offers the highest release when it was made at or after the commit, to the second', () => {
    assert.equal(updateOf('v1.0.1-0.20230630235959-abcdef123456'), 'v1.3.0');
    assert.equal(updateOf('v1.0.1-0.20230701000000-abcdef123456'), 'v1.3.0');
    assert.equal(updateOf('v1.0.1-0.20230701000001-abcdef123456'), undefined);
  });

  it('says there is nothing when the release is older than the commit, and that is not a gap', () => {
    assert.deepEqual(
      findPinnedUpdate({ ...pinned, baseline: 'v1.0.1-0.20240101000000-abcdef123456' }),
      {
        kind: 'none',
      },
    );
  });

  it('reads all three forms of a pseudo-version', () => {
    assert.equal(updateOf('v0.0.0-20230101000000-abcdef123456'), 'v1.3.0');
    assert.equal(updateOf('v1.0.1-0.20230101000000-abcdef123456'), 'v1.3.0');
    assert.equal(updateOf('v1.3.0-beta.0.20230101000000-abcdef123456'), 'v1.3.0');
  });

  it('offers nothing when the release is not higher by version than the commit’s version', () => {
    // After v1.3.0, so v1.3.0 is older by version although it is later by time than the stamp.
    assert.equal(updateOf('v1.3.1-0.20230101000000-abcdef123456'), undefined);
    // A commit after v1.2.1 is below v1.3.0 by version, and so v1.3.0 is offered.
    assert.equal(updateOf('v1.2.2-0.20230101000000-abcdef123456'), 'v1.3.0');
  });

  it('looks only at the highest release, as Go does, and does not fall back to a lower one', () => {
    // v1.3.0 is older than this commit, v1.2.1 is newer: Go offers neither.
    const oldest = new Map([
      ['v1.3.0', '2022-01-01T00:00:00Z'],
      ['v1.2.1', '2023-06-01T00:00:00Z'],
    ]);

    assert.deepEqual(
      findPinnedUpdate({
        ...base,
        baseline: 'v1.0.1-0.20230501000000-abcdef123456',
        releaseTimes: oldest,
      }),
      { kind: 'none' },
    );
  });

  it('takes no pre-release unless asked, whatever the pre-release in a pseudo-version says', () => {
    assert.equal(updateOf('v1.0.1-0.20230101000000-abcdef123456'), 'v1.3.0');
    assert.equal(
      updateOf('v1.0.1-0.20230101000000-abcdef123456', { includePrerelease: true }),
      'v1.4.0-rc.1',
    );
  });

  it('never offers a retracted version or one the project excludes', () => {
    assert.equal(
      updateOf('v1.0.1-0.20230101000000-abcdef123456', {
        retractions: [{ high: 'v1.3.0', low: 'v1.3.0' }],
      }),
      'v1.2.1',
    );
    assert.equal(
      updateOf('v1.0.1-0.20230101000000-abcdef123456', { excluded: new Set(['v1.3.0']) }),
      'v1.2.1',
    );
  });

  it('cannot say, and says why, when the release’s time was not read', () => {
    for (const releaseTimes of [
      undefined,
      new Map<string, string>(),
      new Map([['v1.3.0', 'soon']]),
    ]) {
      const answer = findPinnedUpdate({
        ...base,
        baseline: 'v1.0.1-0.20230101000000-abcdef123456',
        ...(releaseTimes ? { releaseTimes } : {}),
      });

      assert.equal(answer.kind, 'unknown');
      assert.match(
        answer.kind === 'unknown' ? answer.reason : '',
        /date for v1\.3\.0 could not be read/u,
      );
    }
  });

  it('has nothing to compare with when the module lists no release, or the version is no commit', () => {
    assert.deepEqual(
      findPinnedUpdate({ ...pinned, baseline: 'v0.0.0-20230101000000-abcdef123456', versions: [] }),
      { kind: 'none' },
    );
    assert.deepEqual(findPinnedUpdate({ ...pinned, baseline: 'v1.0.0' }), { kind: 'none' });
  });

  it('says what the pin is, when the release was made, and what is not known', () => {
    const answer = findPinnedUpdate({
      ...pinned,
      baseline: 'v1.0.1-0.20230102030405-abcdef123456',
    });

    assert.equal(answer.kind, 'update');
    assert.match(
      answer.kind === 'update' ? (answer.update.note ?? '') : '',
      /commit made on 2023-01-02/u,
    );
    assert.match(
      answer.kind === 'update' ? (answer.update.note ?? '') : '',
      /v1\.3\.0 was published on 2023-07-01/u,
    );
    assert.match(
      answer.kind === 'update' ? (answer.update.note ?? '') : '',
      /cannot say whether it contains that commit/u,
    );
  });

  it('still says when the update raises the go line, after what it says of the pin', () => {
    const answer = findPinnedUpdate({
      ...pinned,
      baseline: 'v1.0.1-0.20230102030405-abcdef123456',
      goLines: new Map([['v1.3.0', '1.23']]),
      projectGo: '1.21',
    });

    assert.equal(answer.kind, 'update');
    assert.match(
      answer.kind === 'update' ? (answer.update.note ?? '') : '',
      /commit made on 2023-01-02.*raises the go line of go\.mod from 1\.21 to 1\.23/u,
    );
    assert.equal(answer.kind === 'update' ? answer.update.needsGo : undefined, '1.23');
  });
});
