import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describeCrate } from '../extension/crateDetails';
import { parseIndexFile } from '../extension/cratesIo';

const CAPTURED = path.join(__dirname, 'fixtures', 'crates-io');
const versionsOf = (name: string) =>
  parseIndexFile(readFileSync(path.join(CAPTURED, `index-${name}`), 'utf8'), name);

describe('describeCrate', () => {
  it('lists every version newest first, and selects the newest release that is not yanked', () => {
    const details = describeCrate('serde', versionsOf('serde'), {
      description: 'A generic serialization/deserialization framework',
      licenses: new Map([['1.0.229', 'MIT OR Apache-2.0']]),
      repository: 'https://github.com/serde-rs/serde',
    });

    assert.equal(details.versions.length, 316);
    assert.equal(details.versions[0]?.version, '1.0.229');
    assert.equal(details.selected?.version, '1.0.229');
    assert.equal(details.selected?.license, 'MIT OR Apache-2.0');
    assert.equal(details.description, 'A generic serialization/deserialization framework');
    assert.deepEqual(
      details.versions.filter((entry) => entry.yanked).map((entry) => entry.version),
      ['1.0.95', '1.0.31', '0.7.6'],
    );
  });

  it('shows the version asked for, yanked or not, with its features, dependencies and rust-version', () => {
    const details = describeCrate('rand', versionsOf('rand'), undefined, '0.7.1');

    assert.equal(details.selected?.version, '0.7.1');
    assert.equal(details.selected?.yanked, true);

    const latest = describeCrate('rand', versionsOf('rand'), undefined, '0.10.3').selected;

    assert.equal(latest?.rustVersion, '1.85');
    assert.ok(latest?.features.includes('std_rng'));
    assert.ok(
      latest?.dependencies.some(
        (dependency) => dependency.name === 'chacha20' && dependency.optional,
      ),
    );
  });

  it('selects a pre-release only when asked to include them, or when nothing else exists', () => {
    const versions = parseIndexFile(
      [
        '{"name":"x","vers":"1.0.0","deps":[],"yanked":false,"features":{}}',
        '{"name":"x","vers":"2.0.0-rc.1","deps":[],"yanked":false,"features":{}}',
      ].join('\n'),
      'x',
    );

    assert.equal(describeCrate('x', versions, undefined).selected?.version, '1.0.0');
    assert.equal(
      describeCrate('x', versions, undefined, undefined, true).selected?.version,
      '2.0.0-rc.1',
    );
    assert.equal(describeCrate('x', versions.slice(1), undefined).selected?.version, '2.0.0-rc.1');
  });

  it('falls back to the newest version when the one asked for is not there', () => {
    assert.equal(
      describeCrate('log', versionsOf('log'), undefined, '9.9.9').selected?.version,
      '0.4.34',
    );
  });
});
