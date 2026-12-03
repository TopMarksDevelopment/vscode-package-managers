import assert from 'node:assert/strict';

import { assertFast } from '../../../../src/family/test/support/timing';
import {
  entriesOf,
  isYamlMap,
  mapOf,
  own,
  parseYaml,
  stringOf,
  YamlReadError,
} from '../extension/yaml';

const LIMIT = 50_000_000;

const lines = (count: number, line: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => line(index)).join('\n');

/** The reader's error, or a failure when it did not throw one. */
function readError(text: string, limit = LIMIT): YamlReadError {
  try {
    parseYaml(text, limit);
  } catch (error) {
    assert.ok(error instanceof YamlReadError, `not a YamlReadError: ${String(error)}`);
    return error;
  }

  assert.fail('the text was read');
}

describe('parseYaml, with hostile input', () => {
  it('refuses an alias bomb quickly, without expanding it', () => {
    const levels = ['a: &a ["x","x","x","x","x","x","x","x","x"]'];

    for (let level = 1; level < 10; level += 1) {
      const previous = String.fromCharCode(96 + level);
      const name = String.fromCharCode(97 + level);
      levels.push(`${name}: &${name} [${Array(9).fill(`*${previous}`).join(',')}]`);
    }

    assertFast('alias bomb', () => assert.match(readError(levels.join('\n')).message, /alias/u));
  });

  it('refuses more than 50 aliases, and reads 50', () => {
    const many = (count: number): string => `a: &a 1\nb: [${Array(count).fill('*a').join(', ')}]\n`;

    assert.equal((own(parseYaml(many(50), LIMIT), 'b') as unknown[]).length, 50);
    assert.match(readError(many(51)).message, /alias/u);
  });

  it('refuses deep nesting of flow and block collections quickly, with an error and no overflow', () => {
    for (const [what, text] of [
      ['flow sequences', `${'['.repeat(20_000)}${']'.repeat(20_000)}`],
      ['flow maps', `${'{a: '.repeat(20_000)}1${'}'.repeat(20_000)}`],
      ['block maps', lines(5000, (index) => `${' '.repeat(index)}k:`)],
      ['a hundred and one levels', `${'['.repeat(101)}${']'.repeat(101)}`],
    ] as const) {
      assertFast(what, () => readError(text), 1000);
    }
  });

  it('reads a hundred levels', () => {
    assert.doesNotThrow(() => parseYaml(`a: ${'['.repeat(99)}${']'.repeat(99)}`, LIMIT));
  });

  it('reads a very long line and many lines quickly', function () {
    // Each step has its own budget below; the four together can pass mocha's default on a slow runner.
    this.timeout(10_000);
    assertFast('long line', () => parseYaml(`a: ${'x'.repeat(5_000_000)}`, LIMIT), 1000);
    assertFast(
      'many keys',
      () =>
        parseYaml(
          lines(50_000, (index) => `k${String(index)}: ^1.0.0`),
          LIMIT,
        ),
      1000,
    );
    assertFast(
      'a flow map of many keys',
      () =>
        parseYaml(
          `a: {${Array.from({ length: 50_000 }, (_, index) => `k${String(index)}: 1`).join(', ')}}`,
          LIMIT,
        ),
      1000,
    );
    assertFast(
      'many anchors',
      () =>
        parseYaml(
          lines(50_000, (index) => `k${String(index)}: &a${String(index)} 1`),
          LIMIT,
        ),
      1000,
    );
  });

  it('refuses a key repeated in one mapping, as pub does', () => {
    assert.match(readError('name: a\nname: b\n').message, /^line 2, column 1: /u);
  });

  it('reads a block scalar that never ends as the rest of the file', () => {
    const value = own(parseYaml(`a: |\n${'  text\n'.repeat(100_000)}`, LIMIT), 'a');

    assert.equal(typeof value, 'string');
  });

  it('refuses a tab where YAML forbids one', () => {
    assert.match(readError('a:\n\tb: 1\n').message, /^line 2, column 1: tab as indent/u);
  });

  it('reads a file that starts with a byte order mark', () => {
    assert.equal(own(parseYaml('\uFEFFname: app\n', LIMIT), 'name'), 'app');
  });

  it('refuses a NUL or another control character anywhere in the text', () => {
    for (const text of ['name: a\u0000b\n', 'name: a\u0007\n', '# \u001B[31m\nname: a\n']) {
      assert.match(readError(text).message, /control character/u);
    }
  });

  it('refuses more than one document', () => {
    assert.match(readError('a: 1\n---\nb: 2\n').message, /multiple docs/u);
  });

  it('refuses text over the limit before reading any of it', () => {
    assert.match(readError('a: 1\n'.repeat(10), 20).message, /longer than 20 characters/u);
  });

  it('never quotes the file in an error', () => {
    const secret = 'https://user:hunter2@corp.example/pub';

    for (const text of [
      `a: "${secret}\n`,
      `a: *${secret.replaceAll(/[:/@.]/gu, '_')}\n`,
      `a: !${secret.replaceAll(/[:/@]/gu, '_')} x\n`,
      `${secret}: 1\n${secret}: 2\n`,
      `a: [${secret}\n`,
    ]) {
      const { message } = readError(text);

      assert.ok(!message.includes('hunter2'), message);
      assert.ok(!message.includes('corp'), message);
    }
  });
});

describe('parseYaml, with what YAML can say', () => {
  it('gives every mapping a null prototype, so __proto__ and constructor are plain keys', () => {
    const value = parseYaml('__proto__: {polluted: true}\nconstructor: 2\ntoString: 3\n', LIMIT);

    assert.equal(Object.getPrototypeOf(value), null);
    assert.deepEqual(
      entriesOf(value).map(([key]) => key),
      ['__proto__', 'constructor', 'toString'],
    );
    assert.equal(own(mapOf(value, '__proto__'), 'polluted'), true);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });

  it('reads flow maps, quoted keys, comments and block scalars', () => {
    const value = parseYaml(
      [
        'name: app # a comment',
        'description: >',
        '  folded',
        '  text',
        '"quoted key": {a: 1, "b": [x, y]}',
        "'single': plain",
      ].join('\n'),
      LIMIT,
    );

    assert.equal(stringOf(value, 'description'), 'folded text\n');
    assert.deepEqual(own(mapOf(value, 'quoted key'), 'b'), ['x', 'y']);
    assert.equal(stringOf(value, 'single'), 'plain');
  });

  it('resolves an alias to the anchored value', () => {
    const value = parseYaml('a: &v ^1.2.0\nb: *v\n', LIMIT);

    assert.equal(stringOf(value, 'b'), '^1.2.0');
  });

  it('keeps a merge key as a plain key instead of merging', () => {
    const value = parseYaml('base: &b {x: 1}\nchild:\n  <<: *b\n', LIMIT);

    assert.equal(own(mapOf(value, 'child'), 'x'), undefined);
    assert.ok(isYamlMap(own(mapOf(value, 'child'), '<<')));
  });

  it('refuses a tag it does not know, and reads no YAML 1.1 type', () => {
    assert.match(readError('a: !custom 1\n').message, /tag/u);
    assert.match(readError('a: !!binary aGk=\n').message, /tag/u);
    assert.equal(stringOf(parseYaml('a: 2001-12-14\n', LIMIT), 'a'), '2001-12-14');
    assert.equal(stringOf(parseYaml('a: yes\n', LIMIT), 'a'), 'yes');
  });

  it('reads the YAML 1.2 core scalars', () => {
    const value = parseYaml('a: 1.0\nb: ~\nc: true\nd: "1.0"\n', LIMIT);

    assert.equal(own(value, 'a'), 1);
    assert.equal(own(value, 'b'), null);
    assert.equal(own(value, 'c'), true);
    assert.equal(own(value, 'd'), '1.0');
  });

  it('drops a key that is not a string, which no pubspec field or package name can be', () => {
    const value = parseYaml('1: a\ntrue: b\n? [x]\n: c\nname: d\n', LIMIT);

    assert.deepEqual(
      entriesOf(value).map(([key]) => key),
      ['name'],
    );
  });

  it('reads an empty document as nothing, and a document that is not a mapping as itself', () => {
    assert.equal(parseYaml('', LIMIT), null);
    assert.equal(parseYaml('# only a comment\n', LIMIT), null);
    assert.deepEqual(parseYaml('- a\n- b\n', LIMIT), ['a', 'b']);
  });
});
