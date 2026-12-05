import assert from 'node:assert/strict';

import {
  baselineOf,
  compareVersionsDescending,
  findUpdate,
  floorOf,
  isAffected,
  isRegistryRange,
  plausibleVersion,
  strictestCeiling,
  vscodeTypesCeiling,
  vscodeVersionOf,
  withinCeiling,
} from '../extension/versions';

const released = (...versions: string[]): { deprecated: boolean; version: string }[] =>
  versions.map((version) => ({ deprecated: false, version }));

describe('isRegistryRange', () => {
  it('accepts version ranges', () => {
    for (const range of ['1.2.3', '^1.2.0', '~2.0.0', '>=1 <3', '1.x', '1.2.3 || 2.0.0']) {
      assert.equal(isRegistryRange(range), true, range);
    }
  });

  it('rejects specifiers the package manager resolves itself', () => {
    for (const range of [
      'workspace:*',
      'file:../local',
      'link:../local',
      'github:owner/repo',
      'git+https://example.test/repo.git',
      'npm:other@^1.0.0',
      'latest',
      'next',
      '*',
      '',
    ]) {
      assert.equal(isRegistryRange(range), false, range);
    }
  });
});

describe('baselineOf', () => {
  it('prefers the lockfile version', () => {
    assert.deepEqual(baselineOf('^4.0.0', '4.17.21'), { source: 'lockfile', version: '4.17.21' });
  });

  it('says where the installed version was read', () => {
    assert.equal(baselineOf('^4.0.0', '4.17.21', 'installed')?.source, 'installed');
  });

  it('takes a range that names exactly one version as that version', () => {
    assert.deepEqual(baselineOf('4.1.2', undefined), { source: 'range', version: '4.1.2' });
    assert.deepEqual(baselineOf('v4.1.2', undefined), { source: 'range', version: '4.1.2' });
  });

  it('guesses no version from a range that allows more than one', () => {
    for (const range of ['^4.1.2', '~4.1.2', '>=2.0.0 <3', '4.x', '4', '1.0.0 || 2.0.0']) {
      assert.equal(baselineOf(range, undefined), undefined, range);
    }
  });

  it('has no baseline for specifiers that are not registry versions', () => {
    assert.equal(baselineOf('workspace:*', undefined), undefined);
    assert.equal(baselineOf('latest', undefined), undefined);
  });
});

describe('floorOf', () => {
  it('is the lowest version a registry range permits, and nothing for another specifier', () => {
    assert.equal(floorOf('^4.1.2'), '4.1.2');
    assert.equal(floorOf('>=2.0.0 <3'), '2.0.0');
    assert.equal(floorOf('4.1.2'), '4.1.2');

    for (const range of ['workspace:*', 'latest', '*', 'github:a/b#main', 'npm:ms@^2.1.0']) {
      assert.equal(floorOf(range), undefined, range);
    }
  });
});

describe('plausibleVersion', () => {
  it('takes a version the range allows, written as a version', () => {
    assert.equal(plausibleVersion('^4.0.0', '4.17.21'), '4.17.21');
    assert.equal(plausibleVersion('^4.0.0', 'v4.17.21'), '4.17.21');
    assert.equal(plausibleVersion('~1.2.0', '1.2.9'), '1.2.9');
    assert.equal(plausibleVersion('^1.0.0-beta.1', '1.0.0-beta.2'), '1.0.0-beta.2');
  });

  it('leaves out one the range does not allow, which a stale lockfile or folder would give', () => {
    assert.equal(plausibleVersion('^5.0.0', '4.17.21'), undefined);
    assert.equal(plausibleVersion('2.0.0', '2.1.3'), undefined);
  });

  it('takes a version as it is for a specifier that is not a registry range', () => {
    for (const range of ['npm:ms@^2.1.0', 'workspace:*', 'latest', '*', 'github:a/b#main']) {
      assert.equal(plausibleVersion(range, '2.1.3'), '2.1.3', range);
    }
  });

  it('is nothing for text that is not a version', () => {
    for (const candidate of [undefined, '', 'latest', 'link:../x', '1.2', 'github:a/b#main']) {
      assert.equal(plausibleVersion('*', candidate), undefined, String(candidate));
    }
  });
});

describe('findUpdate', () => {
  it('returns the highest newer stable version', () => {
    assert.equal(
      findUpdate('1.2.0', released('1.0.0', '1.2.0', '1.10.0', '1.9.0'), false),
      '1.10.0',
    );
  });

  it('returns nothing when the baseline is current', () => {
    assert.equal(findUpdate('2.0.0', released('1.0.0', '2.0.0'), false), undefined);
  });

  it('skips prereleases unless asked or already on one', () => {
    const versions = released('1.0.0', '2.0.0-beta.1');

    assert.equal(findUpdate('1.0.0', versions, false), undefined);
    assert.equal(findUpdate('1.0.0', versions, true), '2.0.0-beta.1');
    assert.equal(findUpdate('2.0.0-alpha.1', versions, false), '2.0.0-beta.1');
  });

  it('never offers a deprecated version', () => {
    const versions = [
      { deprecated: true, version: '3.0.0' },
      { deprecated: false, version: '2.0.0' },
    ];

    assert.equal(findUpdate('1.0.0', versions, false), '2.0.0');
  });
});

describe('compareVersionsDescending', () => {
  it('orders versions numerically, highest first, and sorts non-versions last', () => {
    assert.deepEqual(['1.9.0', '^1.0.0', '1.10.0', '2.0.0'].sort(compareVersionsDescending), [
      '2.0.0',
      '1.10.0',
      '1.9.0',
      '^1.0.0',
    ]);
  });
});

describe('isAffected', () => {
  it('matches a version against an advisory range', () => {
    assert.equal(isAffected('4.17.15', '<4.17.21'), true);
    assert.equal(isAffected('4.17.21', '<4.17.21'), false);
  });
});

describe('the @types/vscode ceiling', () => {
  function allows(engine: string | undefined): string | undefined {
    return vscodeTypesCeiling(engine).ceiling?.allows;
  }

  it('is the lowest VS Code the engine admits, by major and minor', () => {
    assert.equal(allows('^1.116.0'), '1.116');
    assert.equal(allows('>=1.80.0'), '1.80');
    assert.equal(allows('~1.90.2'), '1.90');
    assert.equal(allows('1.95.x'), '1.95');
    assert.equal(allows(' ^1.116.0 '), '1.116');
    assert.equal(allows('^1.117.0-insider'), '1.117');
    assert.equal(allows('>=1.85.0 <2.0.0'), '1.85');
  });

  it('is nothing for a project with no engine', () => {
    assert.deepEqual(vscodeTypesCeiling(undefined), {});
  });

  it('refuses, with a reason, an engine that cannot be read or admits any version', () => {
    for (const engine of ['', '*', 'x', 'latest', 'not a range', '^0.0.1', '>=0.0.0']) {
      const result = vscodeTypesCeiling(engine);
      assert.equal(result.ceiling, undefined, engine);
      assert.match(result.invalid ?? '', /engines\.vscode is not a version range/u, engine);
    }
  });

  it('admits versions up to the allowed minor, patches and prereleases of it included', () => {
    const ceiling = vscodeTypesCeiling('^1.116.0').ceiling;
    assert.ok(ceiling);

    for (const version of ['1.80.0', '1.116.0', '1.116.3', '1.116.0-beta.1', '0.9.0']) {
      assert.equal(withinCeiling(version, ceiling), true, version);
    }

    for (const version of ['1.117.0', '1.117.0-beta.1', '1.120.0', '2.0.0', 'garbage']) {
      assert.equal(withinCeiling(version, ceiling), false, version);
    }
  });

  it('offers the newest update within the ceiling, or none when every newer one is above it', () => {
    const ceiling = vscodeTypesCeiling('^1.116.0').ceiling;
    const registry = released('1.110.0', '1.115.0', '1.116.0', '1.116.1', '1.117.0', '1.120.0');

    assert.equal(findUpdate('1.110.0', registry, false, ceiling), '1.116.1');
    assert.equal(findUpdate('1.110.0', registry, false), '1.120.0');
    assert.equal(findUpdate('1.116.1', registry, false, ceiling), undefined);
  });

  it('names the VS Code a version describes', () => {
    assert.equal(vscodeVersionOf('1.120.3'), '1.120');
    assert.equal(vscodeVersionOf('1.117.0-beta.1'), '1.117');
  });

  it('marks the details against the most restrictive project, ignoring those without a usable engine', () => {
    assert.deepEqual(
      strictestCeiling([
        { name: 'web', vscodeEngine: '^1.116.0' },
        { name: 'api', vscodeEngine: '^1.90.0' },
        { name: 'lib' },
        { name: 'odd', vscodeEngine: '*' },
      ]),
      { ceiling: { allows: '1.90', major: 1, minor: 90 }, project: 'api' },
    );
    assert.equal(strictestCeiling([{ name: 'lib' }]), undefined);
  });
});
