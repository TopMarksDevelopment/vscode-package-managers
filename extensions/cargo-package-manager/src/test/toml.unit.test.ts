import assert from 'node:assert/strict';

import { assertFast } from '../../../../src/family/test/support/timing';
import { entriesOf, own, parseToml, stringOf, tableOf, TomlReadError } from '../extension/toml';

/** Large enough that a reader that rescans the document for each line takes seconds. */
const LIMIT = 50_000_000;

const lines = (count: number, line: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => line(index)).join('\n');

describe('parseToml, with hostile input', () => {
  // smol-toml 1.8.0 looked for the next "." after every quoted key, to the end of the document
  // (GHSA-r4xh-jqrq-34v2): 20,000 such keys before 4 MB of text took about 3 seconds there.
  it('reads many quoted keys before a long value without rescanning the rest', () => {
    const text = `${lines(20_000, (index) => `"k${String(index)}"=1`)}\nz = "${'a'.repeat(4_000_000)}"`;

    assertFast('quoted keys', () => parseToml(text, LIMIT), 500);
  });

  it('reads many key lines', () => {
    const text = lines(50_000, (index) => `key${String(index)} = ${String(index)}`);

    assertFast('key lines', () => parseToml(text, LIMIT), 500);
  });

  it('reads a long dotted key', () => {
    assertFast('dotted key', () => parseToml(`a${'.a'.repeat(4000)} = 1`, LIMIT));
  });

  it('reads many tables, array tables and dotted tables', () => {
    for (const [what, text] of [
      ['tables', lines(20_000, (index) => `[t${String(index)}]\na = 1`)],
      ['array tables', lines(20_000, () => '[[package]]\nname = "x"')],
      ['dotted tables', lines(20_000, (index) => `[a.b.c.t${String(index)}]\nx.y.z = 1`)],
    ] as const) {
      assertFast(what, () => parseToml(text, LIMIT), 500);
    }
  });

  it('reads long strings of each kind', () => {
    for (const [what, text] of [
      ['basic', `x = "${'ab\\n'.repeat(200_000)}"`],
      ['literal', `x = '${'a'.repeat(1_000_000)}'`],
      ['multi-line', `x = '''\n${'abc\n'.repeat(200_000)}'''`],
      ['unterminated', `x = "${'a'.repeat(1_000_000)}`],
      ['comment', `#${'#'.repeat(1_000_000)}\nx = 1`],
    ] as const) {
      assertFast(
        what,
        () => {
          try {
            parseToml(text, LIMIT);
          } catch (error) {
            assert.ok(error instanceof TomlReadError, what);
          }
        },
        500,
      );
    }
  });

  it('refuses deep nesting of inline tables and arrays quickly, with an error and no overflow', () => {
    for (const [what, text] of [
      ['inline tables', `x = ${'{a = '.repeat(5000)}1${'}'.repeat(5000)}`],
      ['arrays', `x = ${'['.repeat(5000)}1${']'.repeat(5000)}`],
    ] as const) {
      assertFast(what, () => assert.throws(() => parseToml(text, LIMIT), TomlReadError));
    }
  });

  it('reads an inline table with many keys', () => {
    const text = `x = {${Array.from({ length: 50_000 }, (_, index) => `k${String(index)} = 1`).join(', ')}}`;

    assertFast('inline keys', () => parseToml(text, LIMIT), 500);
  });

  it('refuses text over the limit before reading any of it', () => {
    assert.throws(() => parseToml('a = 1\n'.repeat(10), 20), /longer than 20 characters/u);
  });
});

describe('parseToml, keys and errors', () => {
  it('keeps "__proto__" and "constructor" as keys, and pollutes nothing', () => {
    const table = parseToml(
      [
        '__proto__ = "a"',
        'constructor.prototype.polluted = 1',
        '[dependencies]',
        '"__proto__" = "1"',
        '[dependencies.toString]',
        'version = "2"',
      ].join('\n'),
      LIMIT,
    );
    const dependencies = tableOf(table, 'dependencies');

    assert.equal(own(table, '__proto__'), 'a');
    assert.deepEqual(
      entriesOf(dependencies).map(([key]) => key),
      ['__proto__', 'toString'],
    );
    assert.equal(stringOf(tableOf(dependencies, 'toString'), 'version'), '2');
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(Object.getPrototypeOf({}), Object.prototype);
  });

  it('reads nothing a table does not hold itself', () => {
    const table = parseToml('a = 1', LIMIT);

    assert.equal(own(table, 'toString'), undefined);
    assert.equal(own(table, 'hasOwnProperty'), undefined);
    assert.equal(tableOf(table, 'constructor'), undefined);
  });

  it('says where the text is wrong without quoting it', () => {
    const secret = 'https://user:s3cr3t-planted@registry.example.test/index';

    assert.throws(
      () => parseToml(`[registries.private]\nindex = "${secret}`, LIMIT),
      (error: unknown) =>
        error instanceof TomlReadError &&
        /^line 2, column \d+: unfinished string$/u.test(error.message) &&
        !error.message.includes('s3cr3t'),
    );
  });

  it('reads a byte order mark as nothing', () => {
    assert.equal(own(parseToml('﻿a = 1', LIMIT), 'a'), 1);
  });
});
