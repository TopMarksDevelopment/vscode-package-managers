import assert from 'node:assert/strict';

import { indexBaseOf } from '../extension/registryIndex';

describe('indexBaseOf', () => {
  it('takes a sparse index over https, or over http to this machine, with one trailing slash', () => {
    for (const [index, base] of [
      ['sparse+https://registry.example.test/index/', 'https://registry.example.test/index'],
      ['sparse+https://registry.example.test', 'https://registry.example.test'],
      ['sparse+https://registry.example.test:8443/a/b//', 'https://registry.example.test:8443/a/b'],
      ['sparse+http://127.0.0.1:4000/', 'http://127.0.0.1:4000'],
      ['sparse+http://localhost/', 'http://localhost'],
      ['sparse+http://[::1]:9/', 'http://[::1]:9'],
    ] as const) {
      assert.deepEqual(indexBaseOf(index), { base }, index);
    }
  });

  it('refuses what is not a sparse index, with the reason, never repeating the address', () => {
    const SECRET = 'S3CR3T-planted';
    const refused: [string, RegExp][] = [
      [`https://git.example.test/org/index`, /Git repository/u],
      [`registry+https://git.example.test/org/index`, /Git repository/u],
      [`sparse+https://deploy:${SECRET}@registry.example.test/`, /user name or password/u],
      [`sparse+https://${SECRET}@registry.example.test/`, /user name or password/u],
      [`sparse+http://registry.example.test/`, /https/u],
      [`sparse+ftp://registry.example.test/`, /https/u],
      [`sparse+file:///srv/index/`, /https/u],
      [`sparse+not an address ${SECRET}`, /cannot be read/u],
      [`sparse+https://registry.example.test/?token=${SECRET}`, /query|fragment/u],
      [`sparse+https://registry.example.test/#${SECRET}`, /query|fragment/u],
      [`sparse+https://registry.example.test/${'a'.repeat(3000)}`, /cannot be read/u],
      [`sparse+https://reg istry.example.test/`, /cannot be read/u],
      [`sparse+https://registry.example.test/a\\b`, /cannot be read/u],
      ['', /cannot be read/u],
    ];

    for (const [index, reason] of refused) {
      const answer = indexBaseOf(index);

      assert.ok('reason' in answer, index.slice(0, 40));
      assert.match(answer.reason, reason, index.slice(0, 40));
      assert.doesNotMatch(answer.reason, new RegExp(`${SECRET}|deploy|registry\\.example`, 'u'));
    }
  });

  it('is cheap for any text', () => {
    const started = performance.now();

    indexBaseOf(`sparse+https://${'a.'.repeat(50_000)}test/`);
    indexBaseOf(`sparse+${':'.repeat(100_000)}`);
    assert.ok(performance.now() - started < 500);
  });
});
