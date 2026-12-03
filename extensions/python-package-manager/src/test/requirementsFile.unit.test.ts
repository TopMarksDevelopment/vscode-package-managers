import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { assertFast } from '../../../../src/family/test/support/timing';
import {
  MAX_REQUIREMENTS_CHARACTERS,
  parseRequirementsFile,
  RequirementsReadError,
} from '../extension/requirementsFile';

const fixture = (name: string): string =>
  readFileSync(path.join(__dirname, 'fixtures', 'workspace', 'pip-app', name), 'utf8');

describe('a requirements file', () => {
  it('reads requirements with their lines, comments, a continuation and hashes', () => {
    const file = parseRequirementsFile(fixture('requirements.txt'));

    assert.deepEqual(
      file.entries.map(({ hashed, line, name, specifier }) => ({ hashed, line, name, specifier })),
      [
        { hashed: false, line: 3, name: 'alpha', specifier: '==1.1.0' },
        { hashed: false, line: 4, name: 'Beta_Pkg', specifier: '>= 0.1.0' },
        { hashed: true, line: 5, name: 'delta', specifier: '==1.0.0' },
      ],
    );
    assert.equal(file.entries[1]?.marker, 'python_version >= "3.9"');
    assert.deepEqual(file.entries[1]?.extras, ['fast']);
    assert.equal(file.includes, 1);
    assert.deepEqual(file.unreadable, []);
  });

  it('names what it does not follow or list, and keeps the index options apart', () => {
    const file = parseRequirementsFile(fixture('requirements-dev.txt'));

    assert.deepEqual(
      file.entries.map((entry) => [entry.name, entry.specifier, entry.direct]),
      [
        ['alpha', '===1.2.0', false],
        ['forked', undefined, true],
      ],
    );
    assert.equal(file.includes, 1);
    assert.equal(file.local, 2);
    assert.deepEqual(file.extraIndexUrls, ['https://packages.example.test/simple/']);
    assert.equal(file.indexUrl, undefined);
    assert.equal(file.noIndex, false);
  });

  it('reads every way an option is written, and never takes its value for a requirement', () => {
    const file = parseRequirementsFile(
      [
        '-i https://one.example.test/simple',
        '--index-url=https://two.example.test/simple',
        '--extra-index-url "https://three.example.test/simple"',
        '--extra-index-url   https://four.example.test/simple  # after',
        '-f ./wheels',
        '--find-links=https://five.example.test/',
        '--no-index',
        '--trusted-host six.example.test',
        '--pre',
        '-r other.txt',
        '--requirement=more.txt',
        '-c constraints.txt',
        '--only-binary :all:',
        '--unknown-option value',
      ].join('\n'),
    );

    assert.equal(file.indexUrl, 'https://two.example.test/simple');
    assert.deepEqual(file.extraIndexUrls, [
      'https://three.example.test/simple',
      'https://four.example.test/simple',
    ]);
    assert.equal(file.findLinks, 2);
    assert.equal(file.noIndex, true);
    assert.equal(file.includes, 3);
    assert.deepEqual(file.entries, []);
    assert.deepEqual(file.unreadable, []);
  });

  it('takes a # for a comment only at the start or after a space', () => {
    const file = parseRequirementsFile('a==1#not-a-comment\nb==1 # comment\n#c==1\n  # d==1\n');

    assert.deepEqual(
      file.entries.map((entry) => entry.name),
      ['b'],
    );
    assert.deepEqual(
      file.unreadable.map((entry) => entry.line),
      [1],
    );
  });

  it('reads Windows and old Mac line ends, a byte order mark and a last line with no end', () => {
    const file = parseRequirementsFile('\ufeffa==1\r\nb==2\rc==3');

    assert.deepEqual(
      file.entries.map((entry) => `${entry.name}@${String(entry.line)}`),
      ['a@1', 'b@2', 'c@3'],
    );
  });
});

describe('a hostile requirements file', () => {
  it('never expands a variable, and says the line was not read', () => {
    const file = parseRequirementsFile(
      'alpha==${SECRET_VERSION}\n--index-url https://${TOKEN}@example.test/simple\nbeta==1\n',
    );

    assert.deepEqual(
      file.entries.map((entry) => entry.name),
      ['beta'],
    );
    assert.equal(file.indexUrl, undefined);
    assert.deepEqual(
      file.unreadable.map((entry) => entry.line),
      [1, 2],
    );
    assert.match(file.unreadable[0]?.reason ?? '', /environment variable/u);
  });

  it('says the index cannot be known when an index line uses a variable', () => {
    const file = parseRequirementsFile(
      'alpha==1\n--index-url https://${CORP_USER}:${CORP_TOKEN}@corp.example.test/simple/\nbeta==1\n',
    );

    assert.equal(file.indexUrl, undefined);
    assert.deepEqual(
      file.entries.map((entry) => entry.name),
      ['alpha', 'beta'],
    );
    assert.equal(file.indexUnknown?.line, 2);
    assert.match(file.indexUnknown?.reason ?? '', /environment variable/u);

    for (const line of [
      '-i ${INDEX}',
      '--extra-index-url=${INDEX}',
      '--no-index ${X}',
      `--index-url https://corp.example.test/${'x'.repeat(5000)}`,
      '-r ${FILE}',
      '--constraint ${FILE}',
    ]) {
      assert.notEqual(parseRequirementsFile(`${line}\nalpha==1\n`).indexUnknown, undefined, line);
    }

    // A requirement that uses a variable is not an index line.
    assert.equal(parseRequirementsFile('alpha==${VERSION}\nbeta==1\n').indexUnknown, undefined);
  });

  it('says the index cannot be known when a line names another file, which may name one', () => {
    for (const line of [
      '-r base.txt',
      '--requirement=base.txt',
      '-c constraints.txt',
      '-rbase.txt',
    ]) {
      const file = parseRequirementsFile(`${line}\nalpha==1\n`);

      assert.equal(file.indexUnknown?.line, 1, line);
      assert.match(file.indexUnknown?.reason ?? '', /another file/u, line);
    }
  });

  it('says the index cannot be known for an option pip reads as an index option and this view does not', () => {
    // Seen with pip 24.0's own reader: a long option may be cut short, and a short one's value
    // may follow it with no space.
    for (const line of [
      '--extra https://x.example.test/simple/',
      '--index https://y.example.test/simple/',
      '--no-i',
      '-ihttps://z.example.test/simple/',
    ]) {
      const file = parseRequirementsFile(`${line}\nalpha==1\n`);

      assert.equal(file.indexUnknown?.line, 1, line);
      assert.match(file.indexUnknown?.reason ?? '', /not read/u, line);
    }

    for (const line of [
      '--index-url https://y.example.test/simple/',
      '--extra-index-url https://x.example.test/simple/',
      '--no-index',
      '--require-hashes',
      '--config-settings key=value',
      '--only-binary :all:',
      '--prefer-binary',
    ]) {
      assert.equal(parseRequirementsFile(`${line}\nalpha==1\n`).indexUnknown, undefined, line);
    }
  });

  // Seen with pip 24.0's own reader: pip reads every option of a line, not only the first, an
  // option that takes a value takes the next word whatever it is, and a word that is no option is
  // passed over.
  it('reads an index option that is not the first option on its line', () => {
    for (const line of [
      '--pre --index-url https://corp.example.test/simple/',
      '--no-binary :all: --index-url https://corp.example.test/simple/',
      '--trusted-host corp.example.test --index-url https://corp.example.test/simple/',
      '--pre --index-url=https://corp.example.test/simple/',
      '--pre -i https://corp.example.test/simple/',
      '--pre "--index-url" https://corp.example.test/simple/',
      "--pre --index-url 'https://corp.example.test/simple/'",
      '--pre https://other.example.test/ --index-url https://corp.example.test/simple/',
    ]) {
      const file = parseRequirementsFile(`${line}\nalpha==1\n`);

      assert.equal(file.indexUrl, 'https://corp.example.test/simple/', line);
      assert.equal(file.indexUnknown, undefined, line);
    }

    const later = parseRequirementsFile(
      '--pre --extra-index-url https://corp.example.test/simple/ --no-index\n--pre -f ./wheels\n',
    );

    assert.deepEqual(later.extraIndexUrls, ['https://corp.example.test/simple/']);
    assert.equal(later.noIndex, true);
    assert.equal(later.findLinks, 1);
  });

  it('says the index cannot be known for a later option it does not read, or that names a file', () => {
    for (const [line, reason] of [
      ['--pre --index https://corp.example.test/simple/', /not read/u],
      ['--pre -ihttps://corp.example.test/simple/', /not read/u],
      ['--pre -r other.txt', /another file/u],
      ['--pre --constraint=c.txt', /another file/u],
      ['--pre --index-url ${INDEX}', /environment variable/u],
      // An option cut short that takes a value: which word is its value cannot be told.
      ['--trusted --index-url https://corp.example.test/simple/', /not read/u],
      // An index option with no address: pip refuses the file.
      ['--pre --index-url', /not read/u],
    ] as const) {
      const file = parseRequirementsFile(`${line}\nalpha==1\n`);

      assert.equal(file.indexUnknown?.line, 1, line);
      assert.match(file.indexUnknown?.reason ?? '', reason, line);
    }
  });

  it('takes the word after an option that has a value as that value, even when it looks like an option', () => {
    const file = parseRequirementsFile(
      '--trusted-host --index-url https://corp.example.test/simple/\nalpha==1\n',
    );

    assert.equal(file.indexUrl, undefined);
    assert.equal(file.indexUnknown, undefined);
  });

  it('lists a path, an address, a drive and an archive as local, never as a name', () => {
    const file = parseRequirementsFile(
      [
        './lib',
        '../lib',
        '/abs/lib',
        '~/lib',
        'C:\\lib',
        'file:///lib',
        'git+https://x/y',
        'thing-1.0.tar.gz',
        '.\\lib',
      ].join('\n'),
    );

    assert.equal(file.local, 9);
    assert.deepEqual(file.entries, []);
  });

  it('reads a name that is a property of every object as an ordinary name', () => {
    const file = parseRequirementsFile('constructor==1\n__proto__==1\ntoString==1\n');

    assert.deepEqual(
      file.entries.map((entry) => entry.name),
      ['constructor', 'toString'],
    );
    assert.equal(file.unreadable.length, 1);
  });

  it('refuses a NUL, a line too long, a file too long and too many lines', () => {
    assert.equal(parseRequirementsFile('a==1\0\n').unreadable.length, 1);
    assert.equal(parseRequirementsFile(`a==1 ; ${'x'.repeat(5000)}\n`).unreadable.length, 1);
    assert.throws(
      () => parseRequirementsFile('a'.repeat(MAX_REQUIREMENTS_CHARACTERS + 1)),
      RequirementsReadError,
    );
    assert.throws(() => parseRequirementsFile('a==1\n'.repeat(5001)), /more than 5000 lines/u);
  });

  it('keeps only so many unreadable lines, however many there are', () => {
    assert.equal(parseRequirementsFile('!!\n'.repeat(4000)).unreadable.length, 50);
  });

  it('joins a continuation that never ends into one line, and reads on', () => {
    const file = parseRequirementsFile(`a==1 \\\n${'  \\\n'.repeat(2000)}`);

    assert.deepEqual(
      file.entries.map((entry) => entry.name),
      ['a'],
    );
  });

  it('reads long, repetitive text in time that grows with its length', () => {
    const shapes = [
      `${'a==1 \\\n'.repeat(4000)}`,
      `${'#'.repeat(100_000)}`,
      `a${' #'.repeat(50_000)}`,
      `${'a==1 --hash=sha256:00 '.repeat(4000)}`,
      `a ${' --'.repeat(1300)}`,
      `--extra-index-url ${'x '.repeat(50_000)}`,
      `${'\r'.repeat(4999)}`,
    ];

    assertFast(
      'reading a requirements file',
      () => {
        for (const shape of shapes) {
          parseRequirementsFile(shape);
        }
      },
      1000,
    );
  });
});
