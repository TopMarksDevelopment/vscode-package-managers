import assert from 'node:assert/strict';

import {
  compareVersionText,
  formatVersionRangeText,
  isPrerelease,
  normalizeVersion,
  parseVersion,
  parseVersionRange,
  requestedBaselineVersion,
  satisfiesRange,
} from '../extension/packages/nugetVersion';

function version(text: string) {
  const parsed = parseVersion(text);
  assert.ok(parsed, `Expected ${text} to parse`);
  return parsed;
}

describe('NuGet versions', () => {
  it('parses one to four numeric parts, release labels and metadata', () => {
    assert.equal(normalizeVersion(version('1')), '1.0.0');
    assert.equal(normalizeVersion(version('1.2')), '1.2.0');
    assert.equal(normalizeVersion(version('1.2.3.0')), '1.2.3');
    assert.equal(normalizeVersion(version('1.2.3.4')), '1.2.3.4');
    assert.equal(normalizeVersion(version('1.2.3-Beta.1+sha.abc')), '1.2.3-Beta.1');
    assert.equal(version('1.2.3+build').metadata, 'build');
    assert.equal(isPrerelease(version('1.0.0-rc.1')), true);
    assert.equal(isPrerelease(version('1.0.0')), false);
  });

  it('rejects text that is not a NuGet version', () => {
    for (const text of ['', 'v1.0', '1.0.0.0.0', '1..0', '1.0-', '1.0+', '$(Version)', '1.*']) {
      assert.equal(parseVersion(text), undefined, text);
    }
  });

  it('orders versions using NuGet precedence', () => {
    const ordered = [
      '1.0.0-alpha',
      '1.0.0-alpha.1',
      '1.0.0-alpha.beta',
      '1.0.0-beta',
      '1.0.0-beta.2',
      '1.0.0-beta.11',
      '1.0.0-rc.1',
      '1.0.0',
      '1.0.0.1',
      '1.0.1',
      '1.10.0',
      '2.0.0',
    ];
    const shuffled = [...ordered].reverse();

    assert.deepEqual(shuffled.sort(compareVersionText), ordered);
  });

  it('treats release labels case-insensitively and ignores metadata when comparing', () => {
    assert.equal(compareVersionText('1.0.0-BETA', '1.0.0-beta'), 0);
    assert.equal(compareVersionText('1.0.0+one', '1.0.0+two'), 0);
    assert.equal(compareVersionText('1.0', '1.0.0.0'), 0);
  });

  it('orders unparseable text after valid versions', () => {
    assert.deepEqual(['$(Version)', '2.0.0', '1.0.0'].sort(compareVersionText), [
      '1.0.0',
      '2.0.0',
      '$(Version)',
    ]);
  });
});

describe('NuGet version ranges', () => {
  it('treats a plain version as an inclusive minimum', () => {
    const range = parseVersionRange('1.2.3');
    assert.ok(range);
    assert.equal(satisfiesRange(range, version('1.2.3')), true);
    assert.equal(satisfiesRange(range, version('9.0.0')), true);
    assert.equal(satisfiesRange(range, version('1.2.2')), false);
  });

  it('parses exact, bounded and open-ended interval notation', () => {
    const exact = parseVersionRange('[1.0.0]');
    const bounded = parseVersionRange('[1.0, 2.0)');
    const maximum = parseVersionRange('(,2.0]');
    const exclusive = parseVersionRange('(1.0,)');
    assert.ok(exact && bounded && maximum && exclusive);

    assert.equal(satisfiesRange(exact, version('1.0.0')), true);
    assert.equal(satisfiesRange(exact, version('1.0.1')), false);
    assert.equal(satisfiesRange(bounded, version('1.9.9')), true);
    assert.equal(satisfiesRange(bounded, version('2.0.0')), false);
    assert.equal(satisfiesRange(maximum, version('2.0.0')), true);
    assert.equal(satisfiesRange(maximum, version('0.1.0')), true);
    assert.equal(satisfiesRange(exclusive, version('1.0.0')), false);
  });

  it('rejects malformed and inverted ranges', () => {
    for (const text of ['', '[1.0', '(1.0)', '[2.0,1.0]', '(1.0,1.0]', '[1.0,2.0,3.0]', '[abc,)']) {
      assert.equal(parseVersionRange(text), undefined, text);
    }
  });

  it('parses floating versions with their lowest matching version', () => {
    const cases: [string, string][] = [
      ['*', '0.0.0'],
      ['*-*', '0.0.0-0'],
      ['1.*', '1.0.0'],
      ['1.2.*', '1.2.0'],
      ['1.*-*', '1.0.0-0'],
      ['1.2.3-*', '1.2.3-0'],
      ['1.2.3-beta.*', '1.2.3-beta'],
      ['[1.*, 2.0)', '1.0.0'],
    ];

    for (const [text, minimum] of cases) {
      const range = parseVersionRange(text);
      assert.ok(range?.floating, text);
      assert.ok(range.min, text);
      assert.equal(normalizeVersion(range.min), minimum, text);
    }

    assert.equal(parseVersionRange('1.*.3'), undefined);
    assert.equal(parseVersionRange('1.2.3-be*ta'), undefined);
  });

  it('derives a baseline only when NuGet would select a fixed version', () => {
    assert.equal(requestedBaselineVersion('1.2.3')?.original, '1.2.3');
    assert.equal(requestedBaselineVersion('[1.2.3]')?.original, '1.2.3');
    assert.equal(requestedBaselineVersion('[1.0,2.0)')?.original, '1.0');
    assert.equal(requestedBaselineVersion('(1.0,)'), undefined);
    assert.equal(requestedBaselineVersion('(,2.0]'), undefined);
    assert.equal(requestedBaselineVersion('1.*'), undefined);
    assert.equal(requestedBaselineVersion('$(SerilogVersion)'), undefined);
  });

  it('formats ranges the way NuGet clients present dependencies', () => {
    assert.equal(formatVersionRangeText('[4.0.1, )'), '>= 4.0.1');
    assert.equal(formatVersionRangeText('[1.0, 2.0)'), '>= 1.0.0 && < 2.0.0');
    assert.equal(formatVersionRangeText('[1.0.0]'), '= 1.0.0');
    assert.equal(formatVersionRangeText('(, )'), 'any version');
    assert.equal(formatVersionRangeText('1.*'), '1.*');
    assert.equal(formatVersionRangeText('not a range'), 'not a range');
  });
});
