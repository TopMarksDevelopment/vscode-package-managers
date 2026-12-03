import assert from 'node:assert/strict';

import { MavenConfigs, MAX_CONFIG_CHARACTERS, readMavenConfig } from '../extension/mavenConfig';
import { MemoryFiles } from './support/files';

const at = '/ws/.mvn/maven.config';

function values(text: string): Record<string, string> {
  return Object.fromEntries(
    [...readMavenConfig(text, at).properties].map(([name, property]) => [name, property.value]),
  );
}

describe('readMavenConfig', () => {
  it('reads one -D argument per line, as Maven 3.9.11 does (seen)', () => {
    assert.deepEqual(values('-Dguava.version=99.0\n-Dbeta.version=77\n'), {
      'beta.version': '77',
      'guava.version': '99.0',
    });
  });

  it('takes everything after the first = as the value, and a bare name as true (seen)', () => {
    assert.deepEqual(values('-Dcommons.version=a=b\n-Deta.version\n'), {
      'commons.version': 'a=b',
      'eta.version': 'true',
    });
  });

  it('keeps a second -D on one line as part of the first value (seen)', () => {
    assert.deepEqual(values('-Da=1 -Db=2'), { a: '1 -Db=2' });
  });

  it('lets the last of a repeated name win (seen)', () => {
    assert.deepEqual(values('-Dguava.version=1\n-Dguava.version=2\n'), { 'guava.version': '2' });
  });

  it('says on which line each was written', () => {
    const read = readMavenConfig('# a comment\n\n-Da=1\n-Db=2\n', at);

    assert.equal(read.properties.get('a')?.line, 3);
    assert.equal(read.properties.get('b')?.line, 4);
  });

  it('reads no other argument, and counts what it left', () => {
    const read = readMavenConfig(
      '-s ../evil-settings.xml\n-Pprod\n--settings=/etc/passwd\n-T 4\n-Da=1\n-D\n-D=x\n-Dbad name=1\n',
      at,
    );

    assert.deepEqual([...read.properties.keys()], ['a']);
    assert.equal(read.other, 7);
  });

  it('does not take a name that is the environment’s, or the model’s own, as a property', () => {
    const read = readMavenConfig(
      '-Denv.SECRET=hunter2\n-Dproject.version=9\n-Dpom.version=9\n-Dok=1\n',
      at,
    );

    assert.deepEqual([...read.properties.keys()], ['ok']);
  });

  it('is not misled by names like an object’s own properties', () => {
    const read = readMavenConfig('-D__proto__=x\n-Dconstructor=y\n-DtoString=z\n', at);

    assert.equal(read.properties.get('__proto__')?.value, 'x');
    assert.equal(read.properties.get('constructor')?.value, 'y');
    assert.equal(({} as { x?: unknown }).x, undefined);
  });

  it('reads at most 500 properties, and a value of at most 1,000 characters', () => {
    const many = Array.from({ length: 2000 }, (_, index) => `-Dp${String(index)}=1`).join('\n');
    const long = `-Dlong=${'x'.repeat(5000)}`;

    assert.equal(readMavenConfig(many, at).properties.size, 500);
    assert.equal(readMavenConfig(long, at).properties.has('long'), false);
  });

  it('refuses a file larger than the limit, in a time that is bounded', () => {
    const started = Date.now();
    const read = readMavenConfig(`-Da=1\n${'-Dx=1\n'.repeat(100_000)}`, at);

    assert.ok(Date.now() - started < 1000);
    assert.equal(read.problem !== undefined, true);
    assert.equal(read.properties.size, 0);
    assert.ok(MAX_CONFIG_CHARACTERS < 100_000 * 6);
  });
});

describe('MavenConfigs', () => {
  const files = (contents: Record<string, string>, links: string[] = []) =>
    new MemoryFiles(new Map(Object.entries(contents)), new Set(links));

  it('finds the nearest .mvn/maven.config above a POM, inside the workspace', async () => {
    const memory = files({
      '/ws/.mvn/maven.config': '-Da=root',
      '/ws/app/pom.xml': '<project/>',
      '/ws/app/sub/pom.xml': '<project/>',
      '/ws/other/.mvn/maven.config': '-Da=other',
      '/ws/other/pom.xml': '<project/>',
      '/ws/pom.xml': '<project/>',
    });
    const configs = new MavenConfigs(memory);

    assert.equal((await configs.of('/ws/app/sub/pom.xml'))?.properties.get('a')?.value, 'root');
    assert.equal((await configs.of('/ws/other/pom.xml'))?.properties.get('a')?.value, 'other');
    assert.equal((await configs.of('/ws/pom.xml'))?.properties.get('a')?.value, 'root');
  });

  it('reads nothing outside the workspace, and finds nothing when there is none', async () => {
    const memory = files({ '/ws/pom.xml': '<project/>', '/outside/.mvn/maven.config': '-Da=1' });

    assert.equal(await new MavenConfigs(memory).of('/ws/pom.xml'), undefined);
    assert.ok(memory.reads.every((location) => location.startsWith('/ws/')));
  });

  it('does not read a maven.config that is a link, or in a folder that is one', async () => {
    const memory = files({ '/ws/.mvn/maven.config': '-Da=1', '/ws/pom.xml': '<project/>' }, [
      '/ws/.mvn/maven.config',
    ]);

    assert.equal(await new MavenConfigs(memory).of('/ws/pom.xml'), undefined);
    assert.equal(memory.reads.includes('/ws/.mvn/maven.config'), false);
  });

  it('reads each file once however many POMs are under it', async () => {
    const memory = files({
      '/ws/.mvn/maven.config': '-Da=1',
      '/ws/a/pom.xml': '<project/>',
      '/ws/b/pom.xml': '<project/>',
    });
    const configs = new MavenConfigs(memory);

    await configs.of('/ws/a/pom.xml');
    await configs.of('/ws/b/pom.xml');
    assert.equal(memory.reads.filter((location) => location === '/ws/.mvn/maven.config').length, 1);
  });
});
