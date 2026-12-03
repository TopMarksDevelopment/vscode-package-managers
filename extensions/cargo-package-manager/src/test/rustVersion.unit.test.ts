import assert from 'node:assert/strict';

import { compareRustVersions, needsNewerRust, parseRustVersion } from '../extension/rustVersion';

describe('rust-version', () => {
  it('reads what Cargo reads: one to three numbers, spaces around, a missing part as zero', () => {
    assert.deepEqual(parseRustVersion('1'), [1, 0, 0]);
    assert.deepEqual(parseRustVersion('1.85'), [1, 85, 0]);
    assert.deepEqual(parseRustVersion('1.85.2'), [1, 85, 2]);
    assert.deepEqual(parseRustVersion(' 1.85'), [1, 85, 0]);
  });

  // Each of these was refused by Cargo 1.97.0 as a `rust-version` (see the Cargo design).
  it('refuses what Cargo refuses', () => {
    for (const text of [
      '',
      '1.85.0-nightly',
      '01.85',
      '1.85.',
      '1.85.0.1',
      'v1.85',
      '1.*',
      '>=1.85',
      '1.85.0+build',
    ]) {
      assert.equal(parseRustVersion(text), undefined, JSON.stringify(text));
    }
  });

  it('orders by number and says whether a version is out of reach of a project', () => {
    assert.equal(compareRustVersions([1, 85, 0], [1, 85, 0]), 0);
    assert.equal(compareRustVersions([1, 99, 0], [1, 85, 3]), 1);
    assert.equal(needsNewerRust('1.99', '1.85'), true);
    assert.equal(needsNewerRust('1.85', '1.85.0'), false);
    assert.equal(needsNewerRust('1.70.0', '1.85'), false);
    assert.equal(needsNewerRust('nonsense', '1.85'), undefined);
    assert.equal(needsNewerRust('1.70', 'nonsense'), undefined);
  });

  it('decides in time that grows with the text', () => {
    assert.equal(parseRustVersion(`1.${'9'.repeat(100_000)}`), undefined);
  });
});
