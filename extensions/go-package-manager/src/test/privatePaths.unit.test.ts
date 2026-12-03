import assert from 'node:assert/strict';

import { matchesPatterns, pathMatch } from '../extension/privatePaths';

/**
 * Every expectation in `pathMatch`'s table was put to `path.Match` of Go 1.24.7 by a scratch program,
 * and where this file first disagreed with it, Go was right: `[-x]`, `[a-]`, `[]a]` and a lone
 * backslash are syntax errors there, so they match nothing here.
 */
describe('pathMatch (the rules of Go path.Match)', () => {
  it('answers as path.Match does', () => {
    for (const [pattern, name, expected] of [
      ['abc', 'abc', true],
      ['*', 'abc', true],
      ['*c', 'abc', true],
      ['a*', 'a', true],
      ['a*', 'abc', true],
      ['a*', 'ab/c', false],
      ['a*/b', 'abc/b', true],
      ['a*/b', 'a/c/b', false],
      ['a*b*c*d*e*/f', 'axbxcxdxe/f', true],
      ['a*b*c*d*e*/f', 'axbxcxdxexxx/f', true],
      ['a*b*c*d*e*/f', 'axbxcxdxe/xxx/f', false],
      ['a*b*c*d*e*/f', 'axbxcxdxexxx/fff', false],
      ['a*b?c*x', 'abxbbxdbxebxczzx', true],
      ['a*b?c*x', 'abxbbxdbxebxczzy', false],
      ['ab[c]', 'abc', true],
      ['ab[b-d]', 'abc', true],
      ['ab[e-g]', 'abc', false],
      ['ab[^c]', 'abc', false],
      ['ab[^b-d]', 'abc', false],
      ['ab[^e-g]', 'abc', true],
      ['a\\*b', 'a*b', true],
      ['a\\*b', 'ab', false],
      ['a?b', 'a☺b', true],
      ['a[^a]b', 'a☺b', true],
      ['a???b', 'a☺b', false],
      ['a[^a][^a][^a]b', 'a☺b', false],
      ['[a-ζ]*', 'α', true],
      ['*[a-ζ]', 'A', false],
      ['a?b', 'a/b', false],
      ['a*b', 'a/b', false],
      ['[\\]a]', ']', true],
      ['[]a]', ']', false],
      ['[a-]', 'a', false],
      ['[-]', '-', false],
      ['[\\-]', '-', true],
      ['[x\\-]', 'x', true],
      ['[x\\-]', '-', true],
      ['[x\\-]', 'z', false],
      ['[-x]', 'x', false],
      ['[a-b-d]', 'c', false],
      ['\\', 'a', false],
      ['[', 'a', false],
      ['[^', 'a', false],
      ['[^bc', 'a', false],
      ['a[', 'a', false],
      ['a[', 'ab', false],
      ['*x', 'xxx', true],
    ] as const) {
      assert.equal(pathMatch(pattern, name), expected, `${pattern} ~ ${name}`);
    }
  });

  it('does not take long for patterns built to backtrack', () => {
    const started = Date.now();

    assert.equal(pathMatch('*a*a*a*a*a*a*a*a*a*a*a*a*b', 'a'.repeat(5000)), false);
    assert.equal(pathMatch(`${'*a'.repeat(500)}b`, 'a'.repeat(5000)), false);
    assert.ok(Date.now() - started < 2000);
  });
});

describe('matchesPatterns (module.MatchPrefixPatterns, which GOPRIVATE uses)', () => {
  it('matches a path and the paths below it, element by element', () => {
    assert.equal(matchesPatterns('rsc.io/private', 'rsc.io/private'), true);
    assert.equal(matchesPatterns('rsc.io/private', 'rsc.io/private/quux'), true);
    assert.equal(matchesPatterns('rsc.io/private', 'rsc.io/privateer'), false);
    assert.equal(matchesPatterns('rsc.io/private', 'rsc.io'), false);
    assert.equal(matchesPatterns('*.corp.example.com', 'git.corp.example.com/team/repo'), true);
    assert.equal(matchesPatterns('*.corp.example.com', 'corp.example.com/team'), false);
    assert.equal(matchesPatterns('example.test/*', 'example.test/alpha'), true);
    assert.equal(matchesPatterns('example.test/*', 'example.test/alpha/v2'), true);
    assert.equal(matchesPatterns('example.test/*', 'example.test'), false);
  });

  it('reads a comma-separated list, skipping empty items and a trailing slash', () => {
    assert.equal(matchesPatterns(',, a.test ,b.test/', 'b.test/x'), true);
    assert.equal(matchesPatterns(',, a.test ', 'a.test'), false);
    assert.equal(matchesPatterns('a.test,b.test/', 'b.test/x'), true);
    assert.equal(matchesPatterns('a.test,,b.test', 'b.test'), true);
    assert.equal(matchesPatterns('', 'b.test'), false);
  });

  it('matches nothing for a pattern path.Match rejects, as Go does', () => {
    assert.equal(matchesPatterns('[', 'a'), false);
    assert.equal(matchesPatterns('a\\', 'a'), false);
  });
});
