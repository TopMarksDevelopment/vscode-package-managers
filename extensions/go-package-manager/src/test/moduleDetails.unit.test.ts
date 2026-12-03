import assert from 'node:assert/strict';

import { parseGoMod } from '../extension/goMod';
import { describeModule } from '../extension/moduleDetails';

const LISTING = {
  latest: 'v1.2.0',
  versions: ['v1.3.0-rc.1', 'v1.2.0', 'v1.1.0', 'v1.0.0'],
};
const NEWEST = parseGoMod(
  '// Deprecated: use alpha.\nmodule example.test/dep\nretract v1.1.0 // broken\nretract [v0.9.0, v0.9.5]\n',
);

describe('describeModule', () => {
  it('lists the versions newest first, leaving out a pre-release unless asked for or in use', () => {
    const plain = describeModule('example.test/dep', LISTING, {
      includePrerelease: false,
      inUse: [],
    });

    assert.deepEqual(
      plain.versions.map((item) => item.version),
      ['v1.2.0', 'v1.1.0', 'v1.0.0'],
    );

    const asked = describeModule('example.test/dep', LISTING, {
      includePrerelease: true,
      inUse: [],
    });
    const used = describeModule('example.test/dep', LISTING, {
      includePrerelease: false,
      inUse: ['v1.3.0-rc.1'],
    });

    assert.equal(asked.versions[0]?.version, 'v1.3.0-rc.1');
    assert.equal(asked.versions[0]?.prerelease, true);
    assert.equal(used.versions[0]?.version, 'v1.3.0-rc.1');
  });

  it('marks a retracted version, and says the module is deprecated, from the newest go.mod', () => {
    const details = describeModule('example.test/dep', LISTING, {
      includePrerelease: false,
      inUse: [],
      newestMod: NEWEST,
      version: 'v1.1.0',
    });

    assert.equal(details.deprecated, 'use alpha.');
    assert.deepEqual(
      details.versions.map((item) => [item.version, item.retracted]),
      [
        ['v1.2.0', false],
        ['v1.1.0', true],
        ['v1.0.0', false],
      ],
    );
    assert.equal(details.selected?.retracted, true);
  });

  it('shows a version in use that the proxy does not list, such as a pseudo-version', () => {
    const pseudo = 'v0.0.0-20240102030405-abcdef123456';
    const details = describeModule('example.test/dep', LISTING, {
      includePrerelease: false,
      inUse: [pseudo],
      version: pseudo,
    });

    assert.equal(details.versions.at(-1)?.version, pseudo);
    assert.equal(details.versions.at(-1)?.pseudo, true);
    assert.equal(details.selected?.version, pseudo);
  });

  it('chooses the latest when nothing is asked for, and carries what the proxy said of it', () => {
    const details = describeModule('example.test/dep', LISTING, {
      facts: { goVersion: '1.23', published: '2024-03-02' },
      includePrerelease: false,
      inUse: [],
    });

    assert.deepEqual(details.selected, {
      goVersion: '1.23',
      published: '2024-03-02',
      retracted: false,
      version: 'v1.2.0',
    });
  });

  it('has no selection for a module with no versions', () => {
    const details = describeModule(
      'example.test/dep',
      { versions: [] },
      { includePrerelease: false, inUse: [] },
    );

    assert.equal(details.selected, undefined);
    assert.deepEqual(details.versions, []);
  });
});
