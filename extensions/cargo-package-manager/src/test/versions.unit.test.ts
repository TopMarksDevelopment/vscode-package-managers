import assert from 'node:assert/strict';

import { compareVersions, isPrerelease } from '../extension/versions';

describe('compareVersions', () => {
  it('orders by semver precedence', () => {
    const ordered = [
      '0.9.0',
      '1.0.0-alpha',
      '1.0.0-alpha.1',
      '1.0.0-alpha.beta',
      '1.0.0-beta',
      '1.0.0-beta.2',
      '1.0.0-beta.11',
      '1.0.0-rc.1',
      '1.0.0',
      '1.0.10',
      '1.2.0',
      '10.0.0',
    ];

    assert.deepEqual([...ordered].reverse().sort(compareVersions), ordered);
  });

  it('ignores build metadata, and puts what cannot be read last', () => {
    assert.equal(compareVersions('1.0.0+a', '1.0.0+b'), 0);
    assert.equal(compareVersions('nonsense', '0.0.1'), -1);
  });

  it('says what is a pre-release', () => {
    assert.equal(isPrerelease('1.0.0-rc.1'), true);
    assert.equal(isPrerelease('1.0.0+build'), false);
  });
});
