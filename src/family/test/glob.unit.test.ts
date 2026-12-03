import assert from 'node:assert/strict';

import { globMatches } from '../extension/glob';
import { assertFast } from './support/timing';

describe('globMatches', () => {
  it('reads a star as any run of characters and everything else as itself', () => {
    assert.equal(globMatches('crates-*', 'crates-a'), true);
    assert.equal(globMatches('*', ''), true);
    assert.equal(globMatches('a*c', 'abbbc'), true);
    assert.equal(globMatches('a*c', 'abbbd'), false);
    assert.equal(globMatches('a.c', 'abc'), false);
    assert.equal(globMatches('?', 'a'), false);
  });

  it('takes at most the product of the two lengths, however many stars the pattern has', () => {
    const pattern = `${'a*'.repeat(500)}b`;
    const name = 'a'.repeat(5000);

    assertFast('many stars', () => assert.equal(globMatches(pattern, name), false));
  });
});
