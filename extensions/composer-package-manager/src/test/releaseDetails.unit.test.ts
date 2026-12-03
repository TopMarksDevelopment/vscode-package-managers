import assert from 'node:assert/strict';

import type { PackageRelease } from '../extension/packagist';
import { describeReleases } from '../extension/releaseDetails';

const release = (version: string, extra: Partial<PackageRelease> = {}): PackageRelease => ({
  keywords: [],
  license: ['MIT'],
  requirements: [],
  version,
  ...extra,
});

describe('describeReleases', () => {
  const releases = [
    release('4.0.0-beta1'),
    release('3.12.1', {
      description: 'Logging',
      homepage: 'https://example.test',
      keywords: ['log'],
    }),
    release('3.5.0', { abandoned: 'a/b', license: ['MIT', 'Apache-2.0'] }),
    release('v2.0.0'),
  ];

  it('lists every release newest first and marks the pre-releases', () => {
    assert.deepEqual(describeReleases('a/c', [...releases].reverse(), undefined).versions, [
      { prerelease: true, version: '4.0.0-beta1' },
      { prerelease: false, version: '3.12.1' },
      { prerelease: false, version: '3.5.0' },
      { prerelease: false, version: 'v2.0.0' },
    ]);
  });

  it('selects the newest stable release by default, not a newer pre-release', () => {
    const selected = describeReleases('a/c', releases, undefined).selected;

    assert.equal(selected?.version, '3.12.1');
    assert.equal(selected?.description, 'Logging');
    assert.equal(selected?.homepage, 'https://example.test');
    assert.deepEqual(selected?.keywords, ['log']);
    assert.equal(selected?.license, 'MIT');
  });

  it('selects the requested release, with its abandonment and licences', () => {
    const selected = describeReleases('a/c', releases, '3.5.0').selected;

    assert.equal(selected?.version, '3.5.0');
    assert.equal(selected?.license, 'MIT, Apache-2.0');
    assert.equal(selected?.abandoned, 'Abandoned; use a/b instead.');
  });

  it('falls back to the default when the requested release does not exist', () => {
    assert.equal(describeReleases('a/c', releases, '9.9.9').selected?.version, '3.12.1');
  });

  it('selects the newest release when every release is a pre-release, and none when there are none', () => {
    assert.equal(
      describeReleases('a/c', [release('2.0.0-RC1'), release('2.0.0-beta1')], undefined).selected
        ?.version,
      '2.0.0-RC1',
    );
    assert.deepEqual(describeReleases('a/c', [], undefined), { id: 'a/c', versions: [] });
  });
});
