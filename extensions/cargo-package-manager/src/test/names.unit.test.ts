import assert from 'node:assert/strict';

import { assertFast } from '../../../../src/family/test/support/timing';
import { indexPath, isValidCrateName, isValidVersion } from '../shared/names';

describe('crate names', () => {
  it('accepts what crates.io accepts', () => {
    for (const name of ['a', 'serde', 'serde_json', 'proc-macro2', 'A1', `a${'b'.repeat(63)}`]) {
      assert.equal(isValidCrateName(name), true, name);
    }
  });

  it('refuses everything that could change an index path or an address', () => {
    for (const name of [
      '',
      '_a',
      '-a',
      '1a',
      '__proto__',
      'a/b',
      '../a',
      'a.b',
      'a b',
      'a%2fb',
      'a?x=1',
      'é',
      `a${'b'.repeat(64)}`,
    ]) {
      assert.equal(isValidCrateName(name), false, name);
      assert.throws(() => indexPath(name), /not a valid crate name/u, name);
    }
  });

  it('places each name in the sparse index as Cargo does, in lower case', () => {
    assert.equal(indexPath('a'), '1/a');
    assert.equal(indexPath('AB'), '2/ab');
    assert.equal(indexPath('log'), '3/l/log');
    assert.equal(indexPath('Serde'), 'se/rd/serde');
    assert.equal(indexPath('getrandom'), 'ge/tr/getrandom');
  });
});

describe('versions as a message may carry them', () => {
  it('accepts semver 2.0, with a pre-release and build metadata', () => {
    for (const version of ['0.1.0', '1.0.229', '1.0.0-rc.1', '0.3.0-alpha.1+build.5', '2.0.0+x']) {
      assert.equal(isValidVersion(version), true, version);
    }
  });

  it('refuses a requirement, a leading zero, an option and anything long', () => {
    for (const version of [
      '^1.0',
      '1.0',
      '01.0.0',
      '-1.0.0',
      '1.0.0-',
      '1.0.0 ',
      `1.0.0-${'a'.repeat(64)}`,
    ]) {
      assert.equal(isValidVersion(version), false, version);
    }
  });

  it('decides in time that grows with the text', () => {
    assertFast('long version', () => isValidVersion(`1.0.0-${'a.'.repeat(500_000)}`));
  });
});
