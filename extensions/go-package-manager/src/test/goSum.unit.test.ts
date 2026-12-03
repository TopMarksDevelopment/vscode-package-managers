import assert from 'node:assert/strict';

import { MAX_GO_SUM_CHARACTERS, parseGoSum } from '../extension/goSum';
import { GoReadError } from '../extension/goSyntax';

const SUM = [
  'example.test/alpha v1.0.0 h1:pSZaXIUbdCxUF0SM1uMOPFfVo/kX3EWmGyCg3yb5XvM=',
  'example.test/alpha v1.0.0/go.mod h1:/GnANtVa+YgBUjvf38tvVdOpP3V8U9tMEciCXEEOVCw=',
  'example.test/beta v0.1.0/go.mod h1:Z9G0kir28R4QM+4XUe8R/XmChhtugM/2pgIBkJ3zNAA=',
  '',
].join('\n');

describe('parseGoSum', () => {
  it('says which hashes a version has, as written by go mod download all (seen)', () => {
    const sum = parseGoSum(SUM);

    assert.deepEqual(sum.hashes('example.test/alpha', 'v1.0.0'), { goMod: true, source: true });
    assert.deepEqual(sum.hashes('example.test/beta', 'v0.1.0'), { goMod: true, source: false });
    assert.deepEqual(sum.hashes('example.test/beta', 'v0.2.0'), { goMod: false, source: false });
    assert.deepEqual(sum.hashes('example.test/gamma', 'v1.0.0'), { goMod: false, source: false });
    assert.equal(sum.entries, 3);
  });

  it('keeps no hash and skips what is not a hash line, counting it', () => {
    const sum = parseGoSum(
      `${SUM}not a line\nexample.test/x v1.0.0 sha256:abc\nexample.test/y v1.0.0 h1:a extra\n`,
    );

    assert.equal(sum.skippedLines, 3);
    assert.ok(!JSON.stringify(sum.hashes('example.test/alpha', 'v1.0.0')).includes('pSZa'));
  });

  it('reads a file with CRLF line ends and tabs', () => {
    const sum = parseGoSum(
      'example.test/a\tv1.0.0\th1:x=\r\nexample.test/a v1.0.0/go.mod h1:y=\r\n',
    );

    assert.deepEqual(sum.hashes('example.test/a', 'v1.0.0'), { goMod: true, source: true });
  });

  it('answers for a hostile name without reading from a prototype', () => {
    const sum = parseGoSum('__proto__ v1.0.0 h1:x=\nconstructor v1.0.0/go.mod h1:x=\n');

    assert.deepEqual(sum.hashes('__proto__', 'v1.0.0'), { goMod: false, source: true });
    assert.deepEqual(sum.hashes('constructor', 'v1.0.0'), { goMod: true, source: false });
    assert.deepEqual(sum.hashes('toString', 'v1.0.0'), { goMod: false, source: false });
  });

  it('refuses a file over the limit, and one with more lines than any project', () => {
    assert.throws(() => parseGoSum('x'.repeat(MAX_GO_SUM_CHARACTERS + 1)), /longer than/u);

    const lines = Array.from({ length: 400_001 }, (_, index) => `m${String(index)} v1.0.0 h1:x=`);
    assert.throws(() => parseGoSum(lines.join('\n')), GoReadError);
  });

  it('reads very many lines, one very long line and no newlines quickly', () => {
    for (const text of [
      Array.from({ length: 300_000 }, (_, index) => `m${String(index)} v1.0.0 h1:x=`).join('\n'),
      `m ${'v'.repeat(5_000_000)} h1:x=`,
      'a '.repeat(2_000_000),
      '\n'.repeat(5_000_000),
    ]) {
      const started = Date.now();

      parseGoSum(text.slice(0, MAX_GO_SUM_CHARACTERS));
      assert.ok(Date.now() - started < 3000);
    }
  });
});
