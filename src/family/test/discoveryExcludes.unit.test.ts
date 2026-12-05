import assert from 'node:assert/strict';

import {
  COMMON_EXCLUDED_FOLDERS,
  enabledExcludePatterns,
  excludeGlob,
  plainAlternatives,
} from '../extension/discoveryExcludes';
import { assertFast } from './support/timing';

describe('what discovery leaves out', () => {
  it('leaves out version control, installed packages and a downloaded VS Code for every manager', () => {
    assert.deepEqual(COMMON_EXCLUDED_FOLDERS, ['.git', 'node_modules', '.vscode-test']);
    assert.deepEqual(excludeGlob([]), {
      glob: '{**/.git/**,**/node_modules/**,**/.vscode-test/**}',
      skipped: [],
    });
  });

  it("adds a manager's own folders, each once, as alternatives of one group", () => {
    assert.equal(
      excludeGlob(['target', 'vendor', 'node_modules']).glob,
      '{**/.git/**,**/node_modules/**,**/.vscode-test/**,**/target/**,**/vendor/**}',
    );
  });

  it("adds the user's patterns after the fixed ones, so they only ever leave out more", () => {
    assert.equal(
      excludeGlob(['dist'], ['**/generated', 'scratch/**']).glob,
      '{**/.git/**,**/node_modules/**,**/.vscode-test/**,**/dist/**,**/generated,scratch/**}',
    );
  });

  it("opens a user's brace group into its choices, since the group cannot hold another", () => {
    assert.equal(
      excludeGlob([], ['**/{fixtures,samples}/**']).glob,
      '{**/.git/**,**/node_modules/**,**/.vscode-test/**,**/fixtures/**,**/samples/**}',
    );
  });

  it('skips a pattern it cannot put in the group, rather than let it split or end the group', () => {
    const result = excludeGlob([], ['a,b', '**/{x', 'y}/**', '**/ok']);

    assert.deepEqual(result.skipped, ['a,b', '**/{x', 'y}/**']);
    assert.equal(result.glob, '{**/.git/**,**/node_modules/**,**/.vscode-test/**,**/ok}');
  });
});

describe('plainAlternatives', () => {
  it('keeps a pattern with no group as it is', () => {
    assert.deepEqual(plainAlternatives('**/*.min.js'), ['**/*.min.js']);
  });

  it('expands every group, nested ones included, in order', () => {
    assert.deepEqual(plainAlternatives('{a,b}/{c,d}'), ['a/c', 'a/d', 'b/c', 'b/d']);
    assert.deepEqual(plainAlternatives('x/{a,{b,c}d}'), ['x/a', 'x/bd', 'x/cd']);
    assert.deepEqual(plainAlternatives('{a,}b'), ['ab', 'b']);
  });

  it('refuses a comma outside a group and an unpaired brace', () => {
    assert.equal(plainAlternatives('a,b'), undefined);
    assert.equal(plainAlternatives('a{b'), undefined);
    assert.equal(plainAlternatives('a}b'), undefined);
    assert.equal(plainAlternatives('a,{b,c}'), undefined);
    assert.equal(plainAlternatives('{b,c}d,e'), undefined);
  });

  it("refuses a pattern that doubles past the bound, quickly, since it comes from the workspace's settings", () => {
    const pattern = '{a,b}'.repeat(40);

    assertFast('many groups', () => assert.equal(plainAlternatives(pattern), undefined));
    assert.equal(plainAlternatives('{a,b}'.repeat(6))?.length, 64);
  });

  it('stops adding patterns once the glob holds a thousand alternatives', () => {
    const many = Array.from({ length: 1200 }, (_, index) => `**/f${String(index)}`);
    const result = excludeGlob([], many);

    assert.equal(result.skipped.length, 1200 - (1000 - COMMON_EXCLUDED_FOLDERS.length));
    assert.equal(result.glob.split(',').length, 1000);
  });
});

describe('enabledExcludePatterns', () => {
  it('takes the patterns set to true, from files.exclude or search.exclude alike', () => {
    assert.deepEqual(
      enabledExcludePatterns({
        '**/.git': true,
        '**/node_modules': false,
        '**/*.js': { when: '$(basename).ts' },
        '': true,
        '**/build': 'true',
        '**/hidden': true,
      }),
      ['**/.git', '**/hidden'],
    );
  });

  it('reads anything that is not a plain object as no patterns', () => {
    for (const value of [undefined, null, true, 'x', ['**/a'], 3]) {
      assert.deepEqual(enabledExcludePatterns(value), []);
    }
  });
});
