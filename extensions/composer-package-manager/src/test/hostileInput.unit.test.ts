import assert from 'node:assert/strict';

import { assertFast } from '../../../../src/family/test/support/timing';
import { parseLock } from '../extension/lock';
import { parseManifest } from '../extension/manifest';

const DEEP_OBJECT = `${'{"a":'.repeat(100_000)}1${'}'.repeat(100_000)}`;

describe('files a repository writes to be expensive or to confuse the reader', () => {
  it('reads a manifest and a lock that are nested very deeply, without failing or waiting', () => {
    assertFast('a manifest', () => parseManifest(DEEP_OBJECT), 2000);
    assertFast('a lock', () => parseLock(DEEP_OBJECT), 2000);
  });

  it('treats __proto__, constructor and toString as names like any other', () => {
    const manifest = parseManifest(
      '{"__proto__":{"polluted":true},"require":{"__proto__/x":"1.0.0","constructor/y":"^1"},"repositories":{"__proto__":{"type":"composer","url":"https://r.test"}}}',
    );

    assert.deepEqual(
      manifest.dependencies.map((dependency) => dependency.name),
      ['__proto__/x', 'constructor/y'],
    );
    assert.equal(({} as { polluted?: boolean }).polluted, undefined);

    const lock = parseLock(
      '{"packages":[{"name":"__proto__/x","version":"9.9.9"},{"name":"constructor/y","version":"8.8.8"}]}',
    );

    assert.equal(lock?.get('toString'), undefined);
    assert.equal(lock?.get('__proto__/x')?.version, '9.9.9');
    assert.equal(({} as { polluted?: boolean }).polluted, undefined);
  });
});
