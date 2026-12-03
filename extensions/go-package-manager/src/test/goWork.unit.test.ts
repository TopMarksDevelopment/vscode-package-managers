import assert from 'node:assert/strict';

import { GoReadError } from '../extension/goSyntax';
import { MAX_USES, parseGoWork } from '../extension/goWork';

describe('parseGoWork', () => {
  it('reads the folders it uses, in a block and alone, and what it replaces', () => {
    const work = parseGoWork(
      [
        'go 1.22',
        'toolchain go1.22.1',
        'use ./single',
        'use (',
        '\t./a',
        '\t"../b" // outside',
        ')',
        'replace example.test/x => ./x',
        'godebug default=go1.21',
        'future thing',
      ].join('\n'),
    );

    assert.deepEqual(work.uses, ['./single', './a', '../b']);
    assert.equal(work.goVersion, '1.22');
    assert.equal(work.toolchain, 'go1.22.1');
    assert.deepEqual(work.replaces[0]?.to, { kind: 'folder' });
    assert.deepEqual(work.unknownDirectives, ['future']);
  });

  it('keeps a use as text and does not open it, whatever it says', () => {
    const work = parseGoWork('use /etc\nuse ../../..\nuse C:\\Windows\nuse ./a/../../b\n');

    assert.deepEqual(work.uses, ['/etc', '../../..', 'C:\\Windows', './a/../../b']);
  });

  it('refuses what Go refuses, and too many folders', () => {
    for (const text of ['use\n', 'use a b\n', 'use (\n./a\n', 'go 1.22\ngo 1.23\n', 'use "a\n']) {
      assert.throws(() => parseGoWork(text), GoReadError, JSON.stringify(text));
    }

    const many = Array.from({ length: MAX_USES + 1 }, (_, index) => `./m${String(index)}`);
    assert.throws(() => parseGoWork(`use (\n${many.join('\n')}\n)\n`), /more than/u);
    assert.throws(() => parseGoWork(`use ${'a'.repeat(2000)}\n`), GoReadError);
  });
});
