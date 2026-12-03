import assert from 'node:assert/strict';

import { assertFast } from '../../../../src/family/test/support/timing';
import { parseRequirement } from '../extension/requirement';

describe('a PEP 508 requirement', () => {
  it('reads a name, extras, a specifier set and a marker', () => {
    assert.deepEqual(parseRequirement('requests'), { direct: false, extras: [], name: 'requests' });
    assert.deepEqual(
      parseRequirement(
        '  Requests [ security , socks ] >= 2.8.1 , == 2.8.* ; python_version < "3.11"  ',
      ),
      {
        direct: false,
        extras: ['security', 'socks'],
        marker: 'python_version < "3.11"',
        name: 'Requests',
        specifier: '>= 2.8.1 , == 2.8.*',
      },
    );
    assert.deepEqual(parseRequirement('alpha (>=1.0,<2)'), {
      direct: false,
      extras: [],
      name: 'alpha',
      specifier: '>=1.0,<2',
    });
    assert.equal(parseRequirement('a.b-c_d==1')?.name, 'a.b-c_d');
  });

  it('keeps nothing of a direct reference but that it is one', () => {
    const secret = 'https://user:hunter2@files.example.test/pkg-1.0.whl';
    const parsed = parseRequirement(`pkg @ ${secret} ; os_name == "nt"`);

    assert.deepEqual(parsed, { direct: true, extras: [], marker: 'os_name == "nt"', name: 'pkg' });
    assert.equal(JSON.stringify(parsed).includes('hunter2'), false);
  });

  it('refuses what is not a requirement, and guesses nothing from part of it', () => {
    for (const text of [
      '',
      '   ',
      '-e .',
      '--index-url=https://example.test',
      './local',
      'https://example.test/a.whl',
      'name[',
      'name[bad extra]',
      'name==',
      'name >= 1.0 <2',
      'name (>=1.0',
      'name ~1.0',
      '_name',
      'name-',
      '[extra]',
      'na me',
      '名前',
    ]) {
      assert.equal(parseRequirement(text), undefined, JSON.stringify(text));
    }
  });

  it('reads a name that is a property of every object as an ordinary name', () => {
    assert.equal(parseRequirement('constructor==1.0')?.name, 'constructor');
    assert.equal(parseRequirement('__proto__==1.0'), undefined);
    assert.equal(parseRequirement('toString[valueOf]>=1')?.extras[0], 'valueOf');
  });

  it('cuts a long marker, and refuses a line too long to be a requirement', () => {
    assert.equal(parseRequirement(`a ; ${'x'.repeat(5000)}`), undefined);
    assert.equal(parseRequirement(`a ; ${'x'.repeat(1000)}`)?.marker?.length, 256);
  });

  it('reads long, repetitive text in time that grows with its length', () => {
    const shapes = [
      `a${'['.repeat(4000)}`,
      `a[${'b,'.repeat(1900)}]`,
      `a${'('.repeat(4000)}`,
      `a ; ${'('.repeat(4000)}`,
      `a${' '.repeat(4000)}`,
      `a @ ${' ;'.repeat(2000)}`,
      `${'a-'.repeat(2000)}`,
      `a>=1${',>=1'.repeat(1000)}`,
    ];

    assertFast('reading a requirement', () => {
      for (let round = 0; round < 500; round += 1) {
        for (const shape of shapes) {
          parseRequirement(shape);
        }
      }
    });
  });
});
