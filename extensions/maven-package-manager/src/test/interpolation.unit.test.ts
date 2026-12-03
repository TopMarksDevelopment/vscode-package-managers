import assert from 'node:assert/strict';

import { Interpolator, MAX_EXPANDED_CHARACTERS } from '../extension/interpolation';

function interpolator(values: Record<string, string>): Interpolator<string> {
  const map = new Map(Object.entries(values));

  return new Interpolator((name) => {
    const value = map.get(name);
    return value === undefined ? undefined : { origin: `set:${name}`, value };
  });
}

describe('Interpolator', () => {
  it('expands names, nested ones included, and says which names the text itself used', () => {
    const expansion = interpolator({ a1: '${a2}', a2: '${a3}-x', a3: '3', b: 'B' }).expand(
      '${a1}.${b}',
    );

    assert.equal(expansion.text, '3-x.B');
    assert.equal(expansion.resolved, true);
    assert.deepEqual(expansion.used, [
      { name: 'a1', origin: 'set:a1' },
      { name: 'b', origin: 'set:b' },
    ]);
  });

  it('leaves a name nothing sets as written, and names it', () => {
    const expansion = interpolator({ a: '${missing}' }).expand('${a}/${nope}');

    assert.equal(expansion.text, '${missing}/${nope}');
    assert.equal(expansion.resolved, false);
    assert.deepEqual(expansion.missing, ['missing', 'nope']);
    assert.deepEqual(expansion.used, [{ name: 'a', origin: 'set:a' }, { name: 'nope' }]);
  });

  it('names a cycle, as Maven does ("recursive expression cycle"), instead of looping', () => {
    const expansion = interpolator({ c1: '${c2}', c2: '${c1}' }).expand('${c1}');

    assert.equal(expansion.resolved, false);
    assert.deepEqual(expansion.cycle, ['c1', 'c2']);
  });

  it('stops a value that grows past the cap', () => {
    const values: Record<string, string> = { p0: 'x'.repeat(10) };

    for (let index = 1; index <= 30; index += 1) {
      values[`p${index}`] = `\${p${index - 1}}\${p${index - 1}}`;
    }

    const started = Date.now();
    const expansion = interpolator(values).expand('${p30}');

    assert.equal(expansion.resolved, false);
    assert.equal(expansion.tooLong, true);
    assert.ok(expansion.text.length <= MAX_EXPANDED_CHARACTERS);
    assert.ok(Date.now() - started < 1_000);
  });

  it('finishes quickly when a doubling chain expands to nothing at all', () => {
    const values: Record<string, string> = { p0: '' };

    for (let index = 1; index <= 60; index += 1) {
      values[`p${index}`] = `\${p${index - 1}}\${p${index - 1}}`;
    }

    const started = Date.now();
    const expansion = interpolator(values).expand('a${p60}b');

    assert.ok(Date.now() - started < 1_000);
    assert.equal(expansion.resolved, false);
    assert.equal(expansion.tooDeep, true);
  });

  it('keeps text that only looks like an expression', () => {
    const expansion = interpolator({}).expand('$ {a} ${ ${unterminated');

    assert.equal(expansion.text, '$ {a} ${ ${unterminated');
    assert.equal(expansion.resolved, true);
  });

  it('asks the lookup once per name, however often a name is used', () => {
    let asked = 0;
    const counting = new Interpolator<string>((name) => {
      asked += 1;
      return name === 'v' ? { origin: 'here', value: '1' } : undefined;
    });

    counting.expand('${v}${v}${v}');
    counting.expand('${v}');
    assert.equal(asked, 1);
  });
});
