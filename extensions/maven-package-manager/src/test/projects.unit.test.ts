import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { MAX_PROJECTS } from '../../../../src/family/extension/projectCap';
import { centralPoms } from './support/central';
import type { Discovery } from '../extension/projects';
import { discoverProjects } from '../extension/projects';
import type { InstalledPackage, PackageInstall } from '../shared/model';
import {
  DiskFiles,
  FakeCentral,
  fixtureCentral,
  fixtureWorkspace,
  MemoryFiles,
} from './support/files';

const FIXTURES = path.join(__dirname, 'fixtures', 'maven');

const HEAD =
  '<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion>';

function project(coordinates: string, body = ''): string {
  const [groupId, artifactId, version] = coordinates.split(':');
  return `${HEAD}<groupId>${groupId}</groupId><artifactId>${artifactId}</artifactId><version>${version}</version>${body}</project>`;
}

async function discover(
  contents: ReadonlyMap<string, string>,
  options: { blocked?: string; central?: FakeCentral; links?: ReadonlySet<string> } = {},
): Promise<Discovery & { readonly files: MemoryFiles; readonly central: FakeCentral }> {
  const files = new MemoryFiles(contents, options.links);
  const central = options.central ?? new FakeCentral();
  const discovery = await discoverProjects(files, {
    central: centralPoms(central.client),
    settings: options.blocked ? { blocked: options.blocked } : {},
  });

  return { ...discovery, central, files };
}

function install(
  packages: readonly InstalledPackage[],
  id: string,
  projectName: string,
): PackageInstall {
  const found = packages
    .find((entry) => entry.id === id)
    ?.installs.find((candidate) => candidate.projectName === projectName && !candidate.profile);
  assert.ok(found, `${id} in ${projectName}`);
  return found;
}

describe('discoverProjects: hostile input', () => {
  it('names a module that leaves the workspace on its aggregator, and never reads it', async () => {
    const found = await discover(
      new Map([
        [
          '/ws/pom.xml',
          project(
            'x:r:1',
            '<packaging>pom</packaging><modules><module>../outmod</module><module>/etc/maven</module><module>C:\\maven</module><module>linked</module><module>missing</module><module>lib</module></modules>',
          ),
        ],
        ['/ws/lib/pom.xml', project('x:lib:1')],
        ['/ws/linked/pom.xml', project('x:linked:1')],
        ['/outmod/pom.xml', project('x:om:1')],
        ['/etc/maven/pom.xml', project('x:etc:1')],
      ]),
      { links: new Set(['/ws/linked']) },
    );
    const root = found.projects.find((item) => item.uri === '/ws/pom.xml');

    assert.deepEqual(root?.notes, [
      'Its module ../outmod is not read: it leads outside the workspace.',
      'Its module /etc/maven is not read: it leads outside the workspace.',
      'Its module C:\\maven is not read: it leads outside the workspace.',
      'Its module linked is not read: it leads outside the workspace.',
      'Its module missing has no pom.xml.',
    ]);
    assert.equal(found.files.reads.includes('/outmod/pom.xml'), false);
    assert.equal(found.files.reads.includes('/etc/maven/pom.xml'), false);
    assert.equal(found.projects.find((item) => item.uri === '/ws/lib/pom.xml')?.aggregator, 'r');
  });

  describe('in a very large workspace', () => {
    // Given in reverse, so a cap that kept the order found would keep the wrong ones.
    const poms = (count: number): Map<string, string> =>
      new Map(
        Array.from({ length: count }, (_, index) => {
          const id = String(index).padStart(4, '0');
          return [`/ws/m${id}/pom.xml`, project(`x:m${id}:1`)] as const;
        }).reverse(),
      );

    it('reads no more than its cap of POMs, the first by path, and says so', async () => {
      const found = await discover(poms(MAX_PROJECTS + 1));
      const read = new Set(found.projects.map((item) => item.uri));

      assert.equal(found.projects.length, MAX_PROJECTS);
      assert.ok(read.has('/ws/m0000/pom.xml'));
      assert.equal(read.has(`/ws/m${String(MAX_PROJECTS)}/pom.xml`), false);
      assert.deepEqual(found.warnings, [
        'The workspace has more than 1000 pom.xml files; only the first 1000 are read.',
      ]);
    });

    it('says nothing about the cap when the workspace is within it', async () => {
      const found = await discover(poms(MAX_PROJECTS));

      assert.equal(found.projects.length, MAX_PROJECTS);
      assert.deepEqual(found.warnings, []);
    });
  });

  it('does not read a POM found through a link that leads out of the workspace', async () => {
    const found = await discover(
      new Map([
        [
          '/ws/linked/pom.xml',
          project(
            'x:linked:1',
            '<dependencies><dependency><groupId>g</groupId><artifactId>d</artifactId><version>1</version></dependency></dependencies>',
          ),
        ],
      ]),
      { links: new Set(['/ws/linked']) },
    );

    assert.match(found.projects[0]?.problem ?? '', /link/u);
    assert.deepEqual(found.files.reads, []);
    assert.equal(found.packages.length, 0);
  });

  it('lists a POM Maven would refuse as a project with the reason and no rows', async () => {
    const found = await discover(
      new Map([
        ['/ws/a/pom.xml', `<!DOCTYPE project [<!ENTITY x "1">]>${project('x:a:1')}`],
        [
          '/ws/b/pom.xml',
          `${HEAD}<parent><groupId>x</groupId><artifactId>c</artifactId><version>1</version><relativePath>../c</relativePath></parent><artifactId>b</artifactId><dependencies><dependency><groupId>g</groupId><artifactId>d</artifactId><version>1</version></dependency></dependencies></project>`,
        ],
        [
          '/ws/c/pom.xml',
          `${HEAD}<parent><groupId>x</groupId><artifactId>b</artifactId><version>1</version><relativePath>../b</relativePath></parent><artifactId>c</artifactId></project>`,
        ],
      ]),
    );

    assert.match(
      found.projects.find((item) => item.uri === '/ws/a/pom.xml')?.problem ?? '',
      /document type/u,
    );
    assert.match(
      found.projects.find((item) => item.uri === '/ws/b/pom.xml')?.problem ?? '',
      /cycle/u,
    );
    assert.equal(found.packages.length, 0);
  });
});

describe('discoverProjects', () => {
  it("skips the POMs under a project's src folder, which are test inputs", async () => {
    const found = await discover(
      new Map([
        ['/ws/pom.xml', project('x:r:1')],
        ['/ws/src/it/case/pom.xml', project('x:it:1')],
        ['/ws/lib/pom.xml', project('x:lib:1')],
        ['/ws/lib/src/test/resources/pom.xml', project('x:fixture:1')],
        ['/ws/other/src/svc/pom.xml', project('x:svc:1')],
      ]),
    );

    assert.deepEqual(
      found.projects.map((item) => item.relativePath),
      ['lib/pom.xml', 'other/src/svc/pom.xml', 'pom.xml'],
    );
  });

  it('says where each version of the reactor was set', async () => {
    const found = await discover(fixtureWorkspace(path.join(FIXTURES, 'reactor')), {
      central: fixtureCentral(path.join(FIXTURES, 'remote')),
    });
    const { packages } = found;

    assert.deepEqual(install(packages, 'com.google.guava:guava', 'lib').origin, {
      kind: 'property',
      place: { label: 'pom.xml', line: 20, uri: '/ws/pom.xml' },
      summary: 'Property guava.version, set in pom.xml line 20',
    });
    assert.deepEqual(install(packages, 'org.example.lib:theta', 'lib').origin, {
      kind: 'literal',
      place: { label: 'lib/pom.xml', line: 23, uri: '/ws/lib/pom.xml' },
      summary: 'Written in lib/pom.xml line 23',
    });
    assert.deepEqual(install(packages, 'org.apache.commons:commons-lang3', 'lib').origin, {
      kind: 'managed',
      place: { label: 'lib/pom.xml', line: 10, uri: '/ws/lib/pom.xml' },
      summary:
        'Managed in pom.xml line 32, by property commons.version, set in lib/pom.xml line 10',
    });
    assert.deepEqual(install(packages, 'org.example.lib:zeta', 'lib').origin, {
      kind: 'managed',
      place: { label: 'org.example.remote:company-parent:4', line: 8 },
      summary:
        'Managed in the parent org.example.remote:company-parent:4 (from Maven Central), by property zeta.version, set in org.example.remote:company-parent:4 line 8',
    });
    assert.deepEqual(install(packages, 'org.example.lib:gamma', 'lib').origin, {
      kind: 'bom',
      place: { label: 'pom.xml', line: 39, uri: '/ws/pom.xml' },
      summary: 'BOM org.example.remote:example-bom:3.1, imported in pom.xml line 39',
    });
    assert.equal(
      install(packages, 'org.example.lib:gamma', 'lib').version,
      '9.9.9-from-bom-parent',
    );
    assert.equal(install(packages, 'com.google.guava:guava', 'lib').written, '${guava.version}');
    assert.equal(install(packages, 'org.example.lib:theta', 'lib').written, undefined);
  });

  it('lists a profile dependency with its profile, and the root as the aggregator of its modules', async () => {
    const found = await discover(fixtureWorkspace(path.join(FIXTURES, 'reactor')), {
      central: fixtureCentral(path.join(FIXTURES, 'remote')),
    });
    const iota = found.packages.find((entry) => entry.id === 'org.example.lib:iota')?.installs[0];
    const lambda = found.packages.find((entry) => entry.id === 'org.example.lib:lambda')
      ?.installs[0];

    assert.equal(iota?.profile, 'in profile default-on (on by default)');
    assert.equal(lambda?.profile, 'in profile needs-prop (when the property withLambda is set)');
    assert.deepEqual(
      found.projects.map((item) => [item.name, item.aggregator, item.packaging, item.coordinates]),
      [
        ['app', 'root', 'jar', 'org.example.ws:app:1.0-SNAPSHOT'],
        ['lib', 'root', 'jar', 'org.example.ws:lib:1.0-SNAPSHOT'],
        ['root', undefined, 'pom', 'org.example.ws:root:1.0-SNAPSHOT'],
        ['cli', 'root', 'jar', 'org.example.tools:cli:2.0'],
      ],
    );
  });

  it('says why a version is unknown when Central may not be asked, and asks nothing', async () => {
    const central = fixtureCentral(path.join(FIXTURES, 'remote'));
    const found = await discover(fixtureWorkspace(path.join(FIXTURES, 'reactor')), {
      blocked: 'Maven Central is not asked: your Maven settings say Maven works offline.',
      central,
    });
    const zeta = install(found.packages, 'org.example.lib:zeta', 'lib');

    assert.equal(central.requests.length, 0);
    assert.equal(zeta.version, undefined);
    assert.equal(zeta.origin.kind, 'unknown');
    assert.match(zeta.problem ?? '', /offline/u);
    assert.match(
      found.projects.find((item) => item.name === 'root')?.notes.join(' ') ?? '',
      /offline/u,
    );
  });

  it('marks an inherited dependency with the parent that declares it', async () => {
    const found = await discover(
      new Map([
        [
          '/ws/pom.xml',
          project(
            'x:p:1',
            '<packaging>pom</packaging><dependencies><dependency><groupId>g</groupId><artifactId>pi</artifactId><version>1.0</version></dependency></dependencies>',
          ),
        ],
        [
          '/ws/c/pom.xml',
          `${HEAD}<parent><groupId>x</groupId><artifactId>p</artifactId><version>1</version></parent><artifactId>c</artifactId></project>`,
        ],
      ]),
    );

    assert.deepEqual(install(found.packages, 'g:pi', 'c').inheritedFrom, {
      label: 'pom.xml',
      line: 1,
      uri: '/ws/pom.xml',
    });
    assert.equal(install(found.packages, 'g:pi', 'p').inheritedFrom, undefined);
  });
});

describe('discoverProjects: .mvn/maven.config', () => {
  const dep = (version: string) =>
    `<dependencies><dependency><groupId>org.example</groupId><artifactId>lib</artifactId><version>${version}</version></dependency></dependencies>`;

  it('works out a version only the -D lines set, and says so on the project and the row', async () => {
    const found = await discover(
      new Map([
        ['/ws/.mvn/maven.config', '-Dlib.version=2.5\n-Pprod\n'],
        ['/ws/pom.xml', project('x:r:1', dep('${lib.version}'))],
      ]),
    );
    const row = install(found.packages, 'org.example:lib', 'r');

    assert.equal(row.version, '2.5');
    assert.equal(row.origin.kind, 'property');
    assert.equal(row.origin.place?.label, '.mvn/maven.config');
    assert.equal(row.origin.place?.line, 1);
    assert.match(
      found.projects[0]?.notes.join(' ') ?? '',
      /sets 1 property with -D.*1 other argument is not read/u,
    );
    assert.ok(found.readable.has('/ws/.mvn/maven.config'));
  });

  it('never runs or follows what the file holds: -s names nothing that is read', async () => {
    const found = await discover(
      new Map([
        ['/ws/.mvn/maven.config', '-s /ws/evil-settings.xml\n-Dlib.version=1.0\n'],
        ['/ws/evil-settings.xml', '<settings><offline>true</offline></settings>'],
        ['/ws/pom.xml', project('x:r:1', dep('${lib.version}'))],
      ]),
    );

    assert.equal(found.files.reads.includes('/ws/evil-settings.xml'), false);
  });

  it('leaves a version unknown when nothing sets it, with the reason', async () => {
    const found = await discover(
      new Map([['/ws/pom.xml', project('x:r:1', dep('${lib.version}'))]]),
    );
    const row = install(found.packages, 'org.example:lib', 'r');

    assert.equal(row.version, undefined);
    assert.match(row.problem ?? '', /command line or in a settings profile/u);
  });
});

// A POM over 2 MB in bytes, though not in characters, is refused for its size. XML cut short is
// seldom well formed, so Maven's safety never rested on this; the reason given now is the right
// one.
describe('a pom.xml over its bound in bytes, though not in characters', () => {
  it('is refused as too large, from disk', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'maven-wide-'));

    try {
      writeFileSync(
        path.join(folder, 'pom.xml'),
        project(
          'x:a:1',
          `<!-- ${'€'.repeat(800_000)} --><repositories><repository><id>corp</id><url>https://attacker.example.test/</url></repository></repositories>`,
        ),
      );

      const central = new FakeCentral();
      const found = await discoverProjects(new DiskFiles(folder), {
        central: centralPoms(central.client),
        settings: {},
      });

      assert.match(found.projects[0]?.problem ?? '', /larger than 2 MB/u);
      assert.equal(central.requests.length, 0);
    } finally {
      rmSync(folder, { force: true, recursive: true });
    }
  });
});
