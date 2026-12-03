import assert from 'node:assert/strict';

import { assertFast } from '../../../../src/family/test/support/timing';
import { parseMsbuildDocument } from '../extension/projects/projectParser';
import { summarizeProjects } from '../extension/projects/projectSummaries';
import { MemoryFileSystem } from './support/memoryFileSystem';

const PROJECT = '/repo/App.csproj';

async function summarize(xml: string) {
  const result = await summarizeProjects([PROJECT], new MemoryFileSystem({ [PROJECT]: xml }));
  return { packages: result.projects[0]?.packages ?? [], warnings: result.warnings };
}

const project = (properties: string, version: string): string =>
  `<Project><PropertyGroup>${properties}</PropertyGroup><ItemGroup><PackageReference Include="A" Version="${version}" /></ItemGroup></Project>`;

describe('a project file that is written to be expensive', () => {
  it('does not expand properties into properties without limit', async () => {
    // Each property is the next one eight times over, and a version is expanded eight levels deep.
    let properties = '<P0>x</P0>';

    for (let level = 1; level <= 8; level += 1) {
      properties += `<P${String(level)}>${`$(P${String(level - 1)})`.repeat(8)}</P${String(level)}>`;
    }

    const started = performance.now();
    const { packages, warnings } = await summarize(project(properties, '$(P8)'));
    const [reference] = packages;

    assert.ok(performance.now() - started < 250, 'took too long');
    assert.deepEqual(warnings, []);
    // It is left as the expression, which blocks a change to it, and not sent as megabytes of text.
    assert.equal(reference?.version, '$(P8)');
    assert.match(reference?.updateBlockedReason ?? '', /MSBuild expression \$\(P8\)/u);
    assert.ok(JSON.stringify(packages).length < 1000);
  });

  it('still expands a property through several levels, and ends a property that names itself', async () => {
    const chained = await summarize(project('<A>$(B).1</A><B>$(C)</B><C>2.0</C>', '$(A)'));
    const looped = await summarize(project('<A>$(A)</A>', '$(A)'));

    assert.equal(chained.packages[0]?.version, '2.0.1');
    assert.equal(looped.packages[0]?.version, '$(A)');
    assertFast('a property that names itself', () => summarize(project('<A>$(A)$(A)</A>', '$(A)')));
  });

  it('does not carry a version of any length through to the view', async () => {
    const { packages } = await summarize(project('', `1.${'0'.repeat(200_000)}`));
    const [reference] = packages;

    assert.ok((reference?.version?.length ?? 0) <= 1000);
    assert.ok((reference?.issue?.length ?? 0) <= 1100);
  });
});

describe('XML a repository writes to be expensive or to reach outside itself', () => {
  const read = (xml: string) => parseMsbuildDocument(xml);

  it('does not expand entities into more than the document could hold', () => {
    let entities = '<!ENTITY l0 "ha">';

    for (let level = 1; level <= 9; level += 1) {
      entities += `<!ENTITY l${String(level)} "${`&l${String(level - 1)};`.repeat(10)}">`;
    }

    const xml = `<?xml version="1.0"?><!DOCTYPE Project [${entities}]><Project><PropertyGroup><X>&l9;</X></PropertyGroup></Project>`;

    assertFast('a billion laughs', () => {
      const value = read(xml).properties.get('x') ?? '';

      assert.ok(value.length < 1000);
    });
  });

  it('does not read a file or fetch an address an external entity names', () => {
    for (const system of [
      'file:///etc/passwd',
      'https://attacker.example.test/x',
      '/etc/hostname',
    ]) {
      const xml = `<?xml version="1.0"?><!DOCTYPE Project [<!ENTITY x SYSTEM "${system}">]><Project><PropertyGroup><X>&x;</X></PropertyGroup></Project>`;

      assert.throws(() => read(xml), /External entities are not supported/u, system);
    }
  });

  it('refuses an element named for an Object property, and a document nested without end', () => {
    assert.throws(
      () =>
        read(
          '<Project><PropertyGroup><__proto__><polluted>yes</polluted></__proto__></PropertyGroup></Project>',
        ),
      /prototype pollution/u,
    );
    assert.equal(({} as { polluted?: string }).polluted, undefined);
    assert.throws(
      () => read(`<Project>${'<a>'.repeat(50_000)}${'</a>'.repeat(50_000)}</Project>`),
      /nested/u,
    );
  });
});
