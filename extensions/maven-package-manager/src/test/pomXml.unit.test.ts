import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { MAX_POM_CHARACTERS, readPom, readXml } from '../extension/pomXml';
import type { PomDocument } from '../extension/pomXml';

const FIXTURES = path.join(__dirname, 'fixtures', 'maven');

const HEAD =
  '<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion>';

function pom(body: string): string {
  return `${HEAD}<groupId>x</groupId><artifactId>a</artifactId><version>1</version>${body}</project>`;
}

function read(text: string): PomDocument {
  const result = readPom(text);

  if (!result.ok) {
    assert.fail(`expected a POM, got: ${result.reason}`);
  }

  return result.pom;
}

function refused(text: string): string {
  const result = readPom(text);

  if (result.ok) {
    assert.fail('expected the POM to be refused');
  }

  return result.reason;
}

function dependency(artifactId: string, version: string): string {
  return `<dependency><groupId>g</groupId><artifactId>${artifactId}</artifactId><version>${version}</version></dependency>`;
}

describe('readPom: hostile input', () => {
  it('refuses a document type declaration with an internal entity, before any expansion', () => {
    const billion = [
      '<!DOCTYPE project [',
      '<!ENTITY a "aaaaaaaaaa">',
      ...Array.from(
        { length: 9 },
        (_, index) =>
          `<!ENTITY ${String.fromCharCode(98 + index)} "${`&${String.fromCharCode(97 + index)};`.repeat(10)}">`,
      ),
      ']>',
    ].join('\n');

    assert.match(refused(`${billion}${pom(`<description>&j;</description>`)}`), /document type/u);
  });

  it('refuses an external entity, and a declaration with no entity at all', () => {
    assert.match(
      refused(
        `<!DOCTYPE project [<!ENTITY x SYSTEM "file:///etc/passwd">]>${pom(`<dependencies>${dependency('d', '&x;')}</dependencies>`)}`,
      ),
      /document type/u,
    );
    // Maven reads this one (seen); refusing every declaration is the simpler rule, and no real POM
    // has one.
    assert.match(refused(`<?xml version="1.0"?><!DOCTYPE project>${pom('')}`), /document type/u);
    assert.match(refused(`<!doctype project>${pom('')}`), /document type/u);
  });

  it('refuses an entity XML does not define, as Maven does ("could not resolve entity")', () => {
    assert.match(refused(pom(`<dependencies>${dependency('d', '&x;')}</dependencies>`)), /entity/u);
    assert.match(refused(pom(`<dependencies>${dependency('d', '1 & 2')}</dependencies>`)), /&/u);
  });

  it('refuses a character reference to no character', () => {
    assert.match(refused(pom(`<dependencies>${dependency('d', '&#0;')}</dependencies>`)), /&/u);
    assert.match(
      refused(pom(`<dependencies>${dependency('d', '&#x110000;')}</dependencies>`)),
      /&/u,
    );
    assert.match(refused(pom(`<dependencies>${dependency('d', '&#xD800;')}</dependencies>`)), /&/u);
  });

  it('refuses nesting deeper than any POM needs, in time that grows with the text', () => {
    const depth = 200_000;
    const started = Date.now();

    assert.match(
      refused(pom(`<properties>${'<a>'.repeat(depth)}${'</a>'.repeat(depth)}</properties>`)),
      /nest|deep/u,
    );
    assert.ok(Date.now() - started < 5_000);
  });

  it('refuses a POM over the size limit without parsing it', () => {
    const filler = `<!-- ${'x'.repeat(MAX_POM_CHARACTERS)} -->`;

    assert.match(refused(pom(filler)), /2 MB|too large/u);
  });

  it('refuses more dependencies than are read, rather than cutting them silently', () => {
    const many = Array.from({ length: 10_000 }, (_, index) => dependency(`d${index}`, '1')).join(
      '',
    );

    assert.match(refused(pom(`<dependencies>${many}</dependencies>`)), /more than 5,000/u);
  });

  it('keeps __proto__, constructor and toString as plain names, reaching into no object', () => {
    const document = read(
      pom(
        '<properties><__proto__>0</__proto__><constructor>1</constructor><toString>2</toString><prototype>3</prototype></properties>',
      ),
    );

    assert.equal(document.properties.get('__proto__')?.value, '0');
    assert.equal(document.properties.get('constructor')?.value, '1');
    assert.equal(document.properties.get('toString')?.value, '2');
    assert.equal(document.properties.get('prototype')?.value, '3');
    assert.equal(document.properties.get('hasOwnProperty'), undefined);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    read(pom('<properties><__proto__><polluted>1</polluted></__proto__></properties>'));
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });

  it('refuses what is not well-formed, or not a POM', () => {
    assert.ok(refused('<project><a></b></project>'));
    assert.ok(refused('<project>'));
    assert.ok(refused(''));
    assert.match(refused('<settings></settings>'), /project/u);
    assert.match(
      refused('<p:project xmlns:p="http://maven.apache.org/POM/4.0.0"></p:project>'),
      /project/u,
    );
    assert.ok(refused(`${pom('')}<project></project>`));
  });

  it('refuses a dependency with two versions rather than choosing one', () => {
    assert.match(
      refused(
        pom(
          '<dependencies><dependency><groupId>g</groupId><artifactId>d</artifactId><version>1</version><version>2</version></dependency></dependencies>',
        ),
      ),
      /version/u,
    );
  });
});

describe('readPom', () => {
  it('reads values as Maven does: references decoded, CDATA as text, comments dropped, trimmed', () => {
    const document = read(
      pom(
        [
          '<dependencies>',
          dependency('charref', '3.12.&#48;'),
          dependency('hex', '3.12.&#x30;'),
          dependency('cdata', '<![CDATA[4.0]]>'),
          dependency('commented', '3.12.0<!-- c -->'),
          dependency('spaced', '\n        6.1\n    '),
          dependency('named', '&lt;1&gt;&amp;&quot;&apos;'),
          '</dependencies>',
        ].join(''),
      ),
    );

    assert.deepEqual(
      document.dependencies.map((item) => [item.artifactId, item.version]),
      [
        ['charref', '3.12.0'],
        ['hex', '3.12.0'],
        ['cdata', '4.0'],
        ['commented', '3.12.0'],
        ['spaced', '6.1'],
        ['named', '<1>&"\''],
      ],
    );
  });

  it('reads the reactor fixture: coordinates, parent, modules, properties and management', () => {
    const root = read(readFileSync(path.join(FIXTURES, 'reactor', 'pom.xml'), 'utf8'));

    assert.equal(root.groupId, 'org.example.ws');
    assert.equal(root.artifactId, 'root');
    assert.equal(root.version, '1.0-SNAPSHOT');
    assert.equal(root.packaging, 'pom');
    assert.deepEqual(root.parent && { ...root.parent, line: undefined }, {
      artifactId: 'company-parent',
      groupId: 'org.example.remote',
      line: undefined,
      relativePath: '',
      version: '4',
    });
    assert.deepEqual(root.modules, ['lib', 'app', 'tools/cli']);
    assert.equal(root.properties.get('guava.version')?.value, '31.1-jre');
    assert.equal(root.properties.get('guava.version')?.line, 20);
    assert.deepEqual(
      root.managed.map((item) => [item.artifactId, item.version, item.type, item.scope]),
      [
        ['commons-lang3', '${commons.version}', undefined, undefined],
        ['delta', '2.0-root-local', undefined, undefined],
        ['example-bom', '${bom.version}', 'pom', 'import'],
        ['second-bom', '1.0', 'pom', 'import'],
      ],
    );
    // The line of each <version>, which Maven's verbose effective POM names (line 32 and 37).
    assert.deepEqual(
      root.managed.slice(0, 2).map((item) => item.versionLine),
      [32, 37],
    );
  });

  it('tells an absent relativePath from an empty one', () => {
    const lib = read(readFileSync(path.join(FIXTURES, 'reactor', 'lib', 'pom.xml'), 'utf8'));
    const app = read(readFileSync(path.join(FIXTURES, 'reactor', 'app', 'pom.xml'), 'utf8'));

    assert.equal(lib.parent?.relativePath, undefined);
    assert.equal(lib.groupId, undefined);
    assert.equal(app.parent?.relativePath, '../pom.xml');
  });

  it("reads profiles' activation as written, with their own properties and dependencies", () => {
    const app = read(readFileSync(path.join(FIXTURES, 'reactor', 'app', 'pom.xml'), 'utf8'));

    assert.deepEqual(
      app.profiles.map((profile) => [
        profile.id,
        profile.activeByDefault,
        profile.activation,
        [...profile.properties.keys()],
        profile.dependencies.map((item) => item.artifactId),
      ]),
      [
        ['default-on', true, 'on by default', ['kappa.version'], ['iota', 'kappa']],
        ['needs-prop', false, 'when the property withLambda is set', [], ['lambda']],
      ],
    );
  });

  it('keeps the last value of a property written twice, as Maven does', () => {
    const document = read(pom('<properties><p>first</p><p>second</p></properties>'));

    assert.equal(document.properties.get('p')?.value, 'second');
  });

  it('notes that a POM declares repositories, and keeps nothing else of them', () => {
    const document = read(
      pom(
        '<repositories><repository><id>corp</id><url>https://user:secret@repo.example.test/</url></repository></repositories>',
      ),
    );

    assert.equal(document.declaresRepositories, true);
    assert.equal(JSON.stringify([...Object.values(document)]).includes('secret'), false);
  });

  it('strips a byte-order mark and counts lines from the first', () => {
    const document = read(
      `\uFEFF<?xml version="1.0"?>\r\n${pom('\r\n<properties>\r\n<a>1</a></properties>')}`,
    );

    assert.equal(document.properties.get('a')?.line, 4);
  });
});

describe('readXml', () => {
  it('reads a settings file with the same rules', () => {
    const result = readXml(
      '<settings><offline>true</offline><mirrors><mirror><mirrorOf>*</mirrorOf></mirror></mirrors></settings>',
      'settings',
    );

    assert.ok(result.ok);
    assert.deepEqual(
      result.root.children.map((child) => child.name),
      ['offline', 'mirrors'],
    );
  });
});
