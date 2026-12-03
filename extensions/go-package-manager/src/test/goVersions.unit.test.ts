import assert from 'node:assert/strict';

import { compareGoVersions, isValidGoVersion } from '../extension/goVersions';

describe('compareGoVersions', () => {
  // The cases of Go 1.24.7's own test of its toolchain version order (internal/gover).
  it('orders versions as Go does', () => {
    for (const [left, right, order] of [
      ['', '', 0],
      ['x', 'x', 0],
      ['', 'x', 0],
      ['1', '1.1', -1],
      ['1.5', '1.6', -1],
      ['1.5', '1.10', -1],
      ['1.6', '1.6.1', -1],
      ['1.19', '1.19.0', 0],
      ['1.19rc1', '1.19', -1],
      ['1.20', '1.20.0', 0],
      ['1.20rc1', '1.20', -1],
      ['1.21', '1.21.0', -1],
      ['1.21', '1.21rc1', -1],
      ['1.21rc1', '1.21.0', -1],
      ['1.6', '1.19', -1],
      ['1.19', '1.19.1', -1],
      ['1.19rc1', '1.19.1', -1],
      ['1.19rc1', '1.19rc2', -1],
      ['1.19.0', '1.19.1', -1],
      ['1.19rc1', '1.19.0', -1],
      ['1.19alpha3', '1.19beta2', -1],
      ['1.19beta2', '1.19rc1', -1],
      ['1.1', '1.99999999999999998', -1],
      ['1.99999999999999998', '1.99999999999999999', -1],
    ] as const) {
      assert.equal(compareGoVersions(left, right), order, `${left} ? ${right}`);
      assert.equal(compareGoVersions(right, left), order === 0 ? 0 : -order, `${right} ? ${left}`);
    }
  });

  it('says what is a version, and treats the rest as lower than any and equal to each other', () => {
    for (const valid of ['1', '1.21', '1.21.0', '1.21rc1', '1.999testmod']) {
      assert.equal(isValidGoVersion(valid), true, valid);
    }

    for (const invalid of [
      '',
      'x',
      'go1.21',
      '1.021',
      '1.21.',
      '1..2',
      '1.2.3.4',
      '1.21RC1',
      '-1.2',
    ]) {
      assert.equal(isValidGoVersion(invalid), false, invalid);
      assert.equal(compareGoVersions(invalid, '1.0'), -1, invalid);
    }
  });

  it('compares very long numbers without losing precision, and quickly', () => {
    const long = '9'.repeat(5000);

    assert.equal(compareGoVersions(`1.${long}`, `1.${long}8`), -1);
    assert.equal(compareGoVersions(`1.${long}`, `1.${long}`), 0);
  });
});
