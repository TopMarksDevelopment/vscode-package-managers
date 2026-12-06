import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { centralPoms } from './support/central';
import type { EffectiveDependency, EffectiveModel, LoadedPom, Place } from '../extension/pomModel';
import { readMavenConfig } from '../extension/mavenConfig';
import { ModelBuilder } from '../extension/pomModel';
import type { WorkspacePom } from '../extension/pomResolver';
import { RemotePoms, WorkspacePomResolver } from '../extension/pomResolver';
import { readPom } from '../extension/pomXml';
import { FakeCentral, fixtureCentral, fixtureWorkspace, MemoryFiles } from './support/files';

const FIXTURES = path.join(__dirname, 'fixtures', 'maven');

const HEAD =
  '<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion>';

function dependency(artifactId: string, version?: string, extra = ''): string {
  return `<dependency><groupId>org.example.lib</groupId><artifactId>${artifactId}</artifactId>${version === undefined ? '' : `<version>${version}</version>`}${extra}</dependency>`;
}

interface Workspace {
  readonly builder: ModelBuilder;
  readonly central: FakeCentral;
  readonly files: MemoryFiles;
  readonly poms: ReadonlyMap<string, WorkspacePom>;
}

async function workspace(
  contents: ReadonlyMap<string, string>,
  options: { blocked?: string; central?: FakeCentral; links?: ReadonlySet<string> } = {},
): Promise<Workspace> {
  const files = new MemoryFiles(contents, options.links);
  const poms = new Map<string, WorkspacePom>();

  for (const location of await files.findPoms(1_000)) {
    const read = readPom((await files.readText(location, 3_000_000)) ?? '');
    poms.set(
      location,
      read.ok
        ? { document: read.pom, source: { kind: 'workspace', location } }
        : { location, reason: read.reason },
    );
  }

  const central = options.central ?? new FakeCentral();
  const resolver = new WorkspacePomResolver(
    files,
    poms,
    new RemotePoms(centralPoms(central.client), options.blocked),
  );

  return { builder: new ModelBuilder(resolver), central, files, poms };
}

function loaded(space: Workspace, location: string): LoadedPom {
  const pom = space.poms.get(location);
  assert.ok(pom && 'document' in pom, `${location} was not read`);
  return pom;
}

function built(model: EffectiveModel): Extract<EffectiveModel, { kind: 'built' }> {
  if (model.kind !== 'built') {
    assert.fail(`refused: ${model.reason}`);
  }

  return model;
}

function byArtifact(model: EffectiveModel, artifactId: string): EffectiveDependency {
  const found = built(model).dependencies.find((item) => item.artifactId === artifactId);
  assert.ok(found, `${artifactId} is not a dependency`);
  return found;
}

/** The coordinates Maven's verbose output names a POM by. */
function coordinatesOf(space: Workspace, place: Place): string {
  if (place.source.kind === 'remote') {
    return place.source.coordinates;
  }

  const document = loaded(space, place.source.location).document;
  return `${document.groupId ?? document.parent?.groupId}:${document.artifactId}:${document.version ?? document.parent?.version}`;
}

interface MavenDependency {
  readonly artifactId: string;
  readonly classifier?: string;
  readonly origin: string;
  readonly version: string;
}

/**
 * The dependencies of each module as Maven's verbose effective POM writes them: the version, and
 * the POM and line its `<version>` came from.
 */
function mavenDependencies(file = 'effective-pom.xml'): Map<string, MavenDependency[]> {
  const text = readFileSync(path.join(FIXTURES, file), 'utf8');
  const modules = new Map<string, MavenDependency[]>();

  for (const block of text.split('<project xmlns').slice(1)) {
    const own = /<\/parent>[\s\S]*?<artifactId>([^<]+)<\/artifactId>/u.exec(block)?.[1];
    const afterManagement = block.slice(block.indexOf('</dependencyManagement>'));
    const section =
      /^[\s\S]*?<\/dependencyManagement>\s*<dependencies>([\s\S]*?)<\/dependencies>/u.exec(
        afterManagement,
      )?.[1];

    assert.ok(own);
    modules.set(
      own,
      [...(section ?? '').matchAll(/<dependency>([\s\S]*?)<\/dependency>/gu)].map((match) => {
        const body = match[1] ?? '';
        const version = /<version>([^<]*)<\/version>\s*<!-- ([^>]*?) -->/u.exec(body);
        const classifier = /<classifier>([^<]*)<\/classifier>/u.exec(body)?.[1];

        return {
          artifactId: /<artifactId>([^<]*)<\/artifactId>/u.exec(body)?.[1] ?? '',
          origin: version?.[2] ?? '',
          version: version?.[1] ?? '',
          ...(classifier ? { classifier } : {}),
        };
      }),
    );
  }

  return modules;
}

describe('ModelBuilder: the reactor Maven ran', () => {
  const locations: Record<string, string> = {
    app: '/ws/app/pom.xml',
    cli: '/ws/tools/cli/pom.xml',
    lib: '/ws/lib/pom.xml',
    root: '/ws/pom.xml',
  };

  it("works out every module's versions, and where each was set, as Maven's effective POM has them", async () => {
    const space = await workspace(fixtureWorkspace(path.join(FIXTURES, 'reactor')), {
      central: fixtureCentral(path.join(FIXTURES, 'remote')),
    });
    const expected = mavenDependencies();

    assert.deepEqual([...expected.keys()].sort(), Object.keys(locations).sort());

    for (const [module, mavens] of expected) {
      const model = built(await space.builder.build(loaded(space, locations[module] ?? '')));
      const app = loaded(space, locations[module] ?? '');
      // The profile on by default is part of Maven's model; here it is its own variant.
      const profiles = await Promise.all(
        app.document.profiles
          .filter((profile) => profile.activeByDefault)
          .map(async (profile) => built(await space.builder.build(app, profile)).dependencies),
      );
      const ours = [...model.dependencies, ...profiles.flat()];

      assert.equal(ours.length, mavens.length, `${module}: the number of dependencies`);

      for (const maven of mavens) {
        const found = ours.find(
          (item) => item.artifactId === maven.artifactId && item.classifier === maven.classifier,
        );

        assert.ok(found?.version, `${module}: ${maven.artifactId} has a version`);
        assert.equal(found.version.value, maven.version, `${module}: ${maven.artifactId}`);
        assert.equal(
          `${coordinatesOf(space, found.version.entry)}, line ${found.version.entry.line}`,
          maven.origin,
          `${module}: where ${maven.artifactId}'s version was set`,
        );
      }
    }
  });

  it('works out the versions as Maven did with a .mvn/maven.config of -D lines, in the project, a remote parent and a BOM (seen)', async () => {
    const space = await workspace(fixtureWorkspace(path.join(FIXTURES, 'reactor')), {
      central: fixtureCentral(path.join(FIXTURES, 'remote')),
    });
    const commandLine = readMavenConfig(
      readFileSync(path.join(FIXTURES, 'reactor-maven.config'), 'utf8'),
      '/ws/.mvn/maven.config',
    );
    const expected = mavenDependencies('effective-pom-maven-config.xml');

    assert.equal(commandLine.properties.size, 4);

    for (const [module, mavens] of expected) {
      const app = loaded(space, locations[module] ?? '');
      const model = built(await space.builder.build(app, undefined, commandLine));
      const profiles = await Promise.all(
        app.document.profiles
          .filter((profile) => profile.activeByDefault)
          .map(
            async (profile) =>
              built(await space.builder.build(app, profile, commandLine)).dependencies,
          ),
      );
      const ours = [...model.dependencies, ...profiles.flat()];

      for (const maven of mavens) {
        const found = ours.find(
          (item) => item.artifactId === maven.artifactId && item.classifier === maven.classifier,
        );

        assert.equal(found?.version?.value, maven.version, `${module}: ${maven.artifactId}`);
        assert.equal(
          `${coordinatesOf(space, found?.version?.entry ?? { source: { kind: 'remote', coordinates: '' } })}, line ${found?.version?.entry.line}`,
          maven.origin,
          `${module}: where ${maven.artifactId}'s version was set`,
        );
      }
    }

    const lib = await space.builder.build(
      loaded(space, locations.lib ?? ''),
      undefined,
      commandLine,
    );

    // The version Maven wrote is the command line's, and the view says the line that set it.
    assert.equal(byArtifact(lib, 'guava').version?.value, '99.0');
    assert.deepEqual(byArtifact(lib, 'guava').version?.properties, [
      {
        name: 'guava.version',
        place: { line: 1, source: { kind: 'workspace', location: '/ws/.mvn/maven.config' } },
      },
    ]);
    assert.equal(byArtifact(lib, 'beta').version?.value, '77');
  });

  it('does not let a .mvn/maven.config set what the environment would (never read)', async () => {
    const space = await workspace(
      new Map([
        [
          '/ws/pom.xml',
          `${HEAD}<groupId>g</groupId><artifactId>a</artifactId><version>1</version><dependencies>${dependency('x', '${env.SECRET}')}</dependencies></project>`,
        ],
      ]),
    );
    const commandLine = readMavenConfig('-Denv.SECRET=planted\n', '/ws/.mvn/maven.config');
    const model = built(
      await space.builder.build(loaded(space, '/ws/pom.xml'), undefined, commandLine),
    );

    assert.equal(byArtifact(model, 'x').version?.value, undefined);
    assert.equal(space.central.requests.length, 0);
  });

  it('says which property set a version, and where that property is', async () => {
    const space = await workspace(fixtureWorkspace(path.join(FIXTURES, 'reactor')), {
      central: fixtureCentral(path.join(FIXTURES, 'remote')),
    });
    const lib = await space.builder.build(loaded(space, locations.lib ?? ''));
    const guava = byArtifact(lib, 'guava').version;
    const commons = byArtifact(lib, 'commons-lang3').version;
    const eta = byArtifact(lib, 'eta').version;

    assert.equal(guava?.via, 'declared');
    assert.deepEqual(guava?.properties, [
      {
        name: 'guava.version',
        place: { line: 20, source: { kind: 'workspace', location: '/ws/pom.xml' } },
      },
    ]);
    // Managed in the root, at a property the module overrides (seen: 3.14.0-lib).
    assert.equal(commons?.via, 'managed');
    assert.equal(commons?.value, '3.14.0-lib');
    assert.deepEqual(commons?.properties[0]?.place, {
      line: 10,
      source: { kind: 'workspace', location: '/ws/lib/pom.xml' },
    });
    // Managed by the remote parent, at a property the workspace root overrides (seen: 2.0-root).
    assert.deepEqual(eta?.entry.source, {
      coordinates: 'org.example.remote:company-parent:4',
      from: 'Maven Central',
      kind: 'remote',
    });
    assert.equal(eta?.properties[0]?.place?.source.kind, 'workspace');
  });

  it('names the BOM an imported version came from, and the import that brought it in', async () => {
    const space = await workspace(fixtureWorkspace(path.join(FIXTURES, 'reactor')), {
      central: fixtureCentral(path.join(FIXTURES, 'remote')),
    });
    const lib = await space.builder.build(loaded(space, locations.lib ?? ''));
    const gamma = byArtifact(lib, 'gamma').version;
    const epsilon = byArtifact(lib, 'epsilon').version;

    assert.equal(gamma?.via, 'bom');
    assert.deepEqual(gamma?.bom, {
      coordinates: 'org.example.remote:example-bom:3.1',
      importedAt: { line: 39, source: { kind: 'workspace', location: '/ws/pom.xml' } },
      // The import's own version names a workspace property: changing it moves the whole BOM.
      properties: [
        {
          name: 'bom.version',
          place: { line: 25, source: { kind: 'workspace', location: '/ws/pom.xml' } },
        },
      ],
    });
    // The BOM's own context: its parent's property, not the root's of the same name (seen).
    assert.equal(gamma?.value, '9.9.9-from-bom-parent');
    assert.deepEqual(gamma?.properties[0]?.place?.source, {
      coordinates: 'org.example.remote:bom-parent:1.0',
      from: 'Maven Central',
      kind: 'remote',
    });
    assert.equal(epsilon?.bom?.coordinates, 'org.example.remote:second-bom:1.0');
  });

  it('marks a dependency in a profile, with how the profile is turned on', async () => {
    const space = await workspace(fixtureWorkspace(path.join(FIXTURES, 'reactor')), {
      central: fixtureCentral(path.join(FIXTURES, 'remote')),
    });
    const app = loaded(space, locations.app ?? '');
    const [onByDefault, byProperty] = app.document.profiles;

    assert.ok(onByDefault && byProperty);
    assert.deepEqual(byArtifact(await space.builder.build(app, onByDefault), 'kappa').profile, {
      activation: 'on by default',
      id: 'default-on',
    });
    assert.equal(
      byArtifact(await space.builder.build(app, onByDefault), 'kappa').version?.value,
      '1.0-profile',
    );
    assert.equal(
      byArtifact(await space.builder.build(app, byProperty), 'lambda').version?.value,
      '1.0',
    );
    assert.equal(
      built(await space.builder.build(app)).dependencies.some((item) => item.profile),
      false,
    );
  });

  it('asks Central only for the four remote POMs, each once, with no redirect followed', async () => {
    const central = fixtureCentral(path.join(FIXTURES, 'remote'));
    const space = await workspace(fixtureWorkspace(path.join(FIXTURES, 'reactor')), { central });

    for (const location of Object.values(locations)) {
      await space.builder.build(loaded(space, location));
    }

    assert.deepEqual(central.requests.map((request) => request.url).sort(), [
      'https://repo.maven.apache.org/maven2/org/example/remote/bom-parent/1.0/bom-parent-1.0.pom',
      'https://repo.maven.apache.org/maven2/org/example/remote/company-parent/4/company-parent-4.pom',
      'https://repo.maven.apache.org/maven2/org/example/remote/example-bom/3.1/example-bom-3.1.pom',
      'https://repo.maven.apache.org/maven2/org/example/remote/second-bom/1.0/second-bom-1.0.pom',
    ]);
    assert.ok(
      central.requests.every(
        (request) => (request.options as { redirect?: string }).redirect === 'manual',
      ),
    );
  });
});

describe('ModelBuilder: rules seen in Maven 3.9.11', () => {
  function single(body: string, parent = ''): Map<string, string> {
    return new Map([
      [
        '/ws/pom.xml',
        `${HEAD}${parent}<groupId>x</groupId><artifactId>a</artifactId><version>1</version>${body}</project>`,
      ],
    ]);
  }

  it('takes the last of a dependency declared twice, and the first of a managed entry', async () => {
    const space = await workspace(
      single(
        `<dependencyManagement><dependencies>${dependency('xi', '1.0-first')}${dependency('xi', '2.0-second')}</dependencies></dependencyManagement><dependencies>${dependency('a1', '1.0')}${dependency('a1', '2.0')}${dependency('xi')}</dependencies>`,
      ),
    );
    const model = await space.builder.build(loaded(space, '/ws/pom.xml'));

    assert.equal(byArtifact(model, 'a1').version?.value, '2.0');
    assert.equal(byArtifact(model, 'xi').version?.value, '1.0-first');
  });

  it('does not import a pom-type entry without import scope, and the dependency has no version', async () => {
    const central = new FakeCentral().add(
      'org.example.remote:second-bom:1.0',
      readFileSync(path.join(FIXTURES, 'remote', 'second-bom-1.0.pom'), 'utf8'),
    );
    const space = await workspace(
      single(
        `<dependencyManagement><dependencies><dependency><groupId>org.example.remote</groupId><artifactId>second-bom</artifactId><version>1.0</version><type>pom</type></dependency></dependencies></dependencyManagement><dependencies>${dependency('epsilon')}</dependencies>`,
      ),
      { central },
    );
    const epsilon = byArtifact(await space.builder.build(loaded(space, '/ws/pom.xml')), 'epsilon');

    assert.equal(epsilon.version, undefined);
    assert.match(epsilon.problem ?? '', /refuse the build/u);
    assert.equal(central.requests.length, 0);
  });

  it('does not manage a dependency whose type or classifier differs from the entry', async () => {
    const space = await workspace(
      single(
        `<dependencyManagement><dependencies>${dependency('beta', '1.5')}</dependencies></dependencyManagement><dependencies>${dependency('beta', undefined, '<classifier>tests</classifier>')}${dependency('beta', undefined, '<type>test-jar</type>')}</dependencies>`,
      ),
    );
    const model = built(await space.builder.build(loaded(space, '/ws/pom.xml')));

    assert.deepEqual(
      model.dependencies.map((item) => [item.classifier, item.type, item.version?.value]),
      [
        ['tests', 'jar', undefined],
        [undefined, 'test-jar', undefined],
      ],
    );
  });

  it("inherits a parent's dependencies after the child's own, the child's winning", async () => {
    const space = await workspace(
      new Map([
        [
          '/ws/pom.xml',
          `${HEAD}<groupId>x</groupId><artifactId>p</artifactId><version>1</version><packaging>pom</packaging><dependencies>${dependency('pi', '1.0-parent')}${dependency('rho', '1.0-parent')}</dependencies></project>`,
        ],
        [
          '/ws/child/pom.xml',
          `${HEAD}<parent><groupId>x</groupId><artifactId>p</artifactId><version>1</version></parent><artifactId>c</artifactId><dependencies>${dependency('rho', '2.0-child')}</dependencies></project>`,
        ],
      ]),
    );
    const model = built(await space.builder.build(loaded(space, '/ws/child/pom.xml')));

    assert.deepEqual(
      model.dependencies.map((item) => [item.artifactId, item.version?.value, item.inherited]),
      [
        ['rho', '2.0-child', false],
        ['pi', '1.0-parent', true],
      ],
    );
  });

  it('names a property nothing sets, and never reads the environment or Java', async () => {
    const secret = 'secret-from-the-environment';
    process.env.MAVEN_TEST_SECRET = secret;

    try {
      const space = await workspace(
        single(
          `<properties><env.SHADOWED>from-pom</env.SHADOWED></properties><dependencies>${dependency('e1', '${env.MAVEN_TEST_SECRET}')}${dependency('e2', '${java.version}')}${dependency('e3', '${nope}')}${dependency('e4', '${env.SHADOWED}')}</dependencies>`,
        ),
      );
      const model = await space.builder.build(loaded(space, '/ws/pom.xml'));

      assert.match(byArtifact(model, 'e1').version?.problem ?? '', /environment is never read/u);
      assert.match(byArtifact(model, 'e2').version?.problem ?? '', /Java's system properties/u);
      assert.match(
        byArtifact(model, 'e3').version?.problem ?? '',
        /\$\{nope\} is not set in any POM read/u,
      );
      // A POM property of such a name is used, as Maven uses it (seen).
      assert.equal(byArtifact(model, 'e4').version?.value, 'from-pom');
      assert.equal(JSON.stringify(built(model).dependencies).includes(secret), false);
    } finally {
      delete process.env.MAVEN_TEST_SECRET;
    }
  });

  it('never sends a value from the environment to Central in place of a BOM version', async () => {
    process.env.MAVEN_TEST_SECRET = 'secret-from-the-environment';

    try {
      const space = await workspace(
        single(
          '<dependencyManagement><dependencies><dependency><groupId>org.example.remote</groupId><artifactId>bom</artifactId><version>${env.MAVEN_TEST_SECRET}</version><type>pom</type><scope>import</scope></dependency></dependencies></dependencyManagement>',
        ),
      );
      const model = built(await space.builder.build(loaded(space, '/ws/pom.xml')));

      assert.equal(space.central.requests.length, 0);
      assert.match(model.notes.join(' '), /could not be worked out/u);
    } finally {
      delete process.env.MAVEN_TEST_SECRET;
    }
  });

  it('works out project.version, its deprecated forms and project.parent.version', async () => {
    const space = await workspace(
      new Map([
        [
          '/ws/pom.xml',
          `${HEAD}<groupId>x</groupId><artifactId>p</artifactId><version>7</version><packaging>pom</packaging></project>`,
        ],
        [
          '/ws/c/pom.xml',
          `${HEAD}<parent><groupId>x</groupId><artifactId>p</artifactId><version>7</version></parent><artifactId>c</artifactId><version>2.0</version><dependencies>${dependency('a', '${project.version}')}${dependency('b', '${pom.version}')}${dependency('c', '${version}')}${dependency('d', '${project.parent.version}')}${dependency('e', '${project.groupId}')}</dependencies></project>`,
        ],
      ]),
    );
    const model = built(await space.builder.build(loaded(space, '/ws/c/pom.xml')));

    assert.deepEqual(
      model.dependencies.map((item) => item.version?.value),
      ['2.0', '2.0', '2.0', '7', 'x'],
    );
  });

  it('matches a parent written with ${revision} to a parent of the same text (seen)', async () => {
    const space = await workspace(
      new Map([
        [
          '/ws/pom.xml',
          `${HEAD}<groupId>x</groupId><artifactId>p</artifactId><version>\${revision}</version><packaging>pom</packaging><properties><revision>7</revision></properties></project>`,
        ],
        [
          '/ws/c/pom.xml',
          `${HEAD}<parent><groupId>x</groupId><artifactId>p</artifactId><version>\${revision}</version></parent><artifactId>c</artifactId><dependencies>${dependency('a', '${project.version}')}</dependencies></project>`,
        ],
      ]),
    );

    assert.equal(
      byArtifact(await space.builder.build(loaded(space, '/ws/c/pom.xml')), 'a').version?.value,
      '7',
    );
    assert.equal(space.central.requests.length, 0);
  });

  it('imports a BOM that is a module of the workspace, not from Central (seen)', async () => {
    const space = await workspace(
      new Map([
        [
          '/ws/bom/pom.xml',
          `${HEAD}<groupId>x</groupId><artifactId>local-bom</artifactId><version>1</version><packaging>pom</packaging><dependencyManagement><dependencies>${dependency('nu', '1.0-local-bom')}</dependencies></dependencyManagement></project>`,
        ],
        [
          '/ws/app/pom.xml',
          `${HEAD}<groupId>x</groupId><artifactId>app</artifactId><version>1</version><dependencyManagement><dependencies><dependency><groupId>x</groupId><artifactId>local-bom</artifactId><version>1</version><type>pom</type><scope>import</scope></dependency></dependencies></dependencyManagement><dependencies>${dependency('nu')}</dependencies></project>`,
        ],
      ]),
    );
    const nu = byArtifact(
      await space.builder.build(loaded(space, '/ws/app/pom.xml')),
      'nu',
    ).version;

    assert.equal(nu?.value, '1.0-local-bom');
    assert.deepEqual(nu?.entry.source, { kind: 'workspace', location: '/ws/bom/pom.xml' });
    assert.equal(space.central.requests.length, 0);
  });
});

describe('ModelBuilder: hostile input', () => {
  it('refuses parents that form a cycle, as Maven does, and asks nothing', async () => {
    const space = await workspace(
      new Map([
        [
          '/ws/a/pom.xml',
          `${HEAD}<parent><groupId>x</groupId><artifactId>b</artifactId><version>1</version><relativePath>../b</relativePath></parent><artifactId>a</artifactId><packaging>pom</packaging></project>`,
        ],
        [
          '/ws/b/pom.xml',
          `${HEAD}<parent><groupId>x</groupId><artifactId>a</artifactId><version>1</version><relativePath>../a</relativePath></parent><artifactId>b</artifactId><packaging>pom</packaging></project>`,
        ],
      ]),
    );
    const model = await space.builder.build(loaded(space, '/ws/a/pom.xml'));

    assert.equal(model.kind, 'refused');
    assert.match(model.kind === 'refused' ? model.reason : '', /cycle/u);
    assert.equal(space.central.requests.length, 0);
  });

  it('refuses a POM that is its own parent', async () => {
    const space = await workspace(
      new Map([
        [
          '/ws/a/pom.xml',
          `${HEAD}<parent><groupId>x</groupId><artifactId>a</artifactId><version>1</version><relativePath>pom.xml</relativePath></parent><artifactId>a</artifactId></project>`,
        ],
      ]),
    );

    assert.equal((await space.builder.build(loaded(space, '/ws/a/pom.xml'))).kind, 'refused');
  });

  it('does not read an explicit relativePath that leaves the workspace, nor fetch in its place', async () => {
    const central = new FakeCentral().add(
      'x:outside:1',
      `${HEAD}<groupId>x</groupId><artifactId>outside</artifactId><version>1</version></project>`,
    );
    const space = await workspace(
      new Map([
        [
          '/ws/child/pom.xml',
          `${HEAD}<parent><groupId>x</groupId><artifactId>outside</artifactId><version>1</version><relativePath>../../outside</relativePath></parent><artifactId>c</artifactId><dependencies>${dependency('a', '${leak}')}</dependencies></project>`,
        ],
        [
          '/outside/pom.xml',
          `${HEAD}<groupId>x</groupId><artifactId>outside</artifactId><version>1</version><properties><leak>from-outside</leak></properties></project>`,
        ],
      ]),
      { central },
    );
    const model = built(await space.builder.build(loaded(space, '/ws/child/pom.xml')));

    assert.match(model.notes.join(' '), /leads outside the workspace/u);
    assert.equal(byArtifact(model, 'a').version?.value, undefined);
    assert.equal(space.files.reads.includes('/outside/pom.xml'), false);
    assert.equal(central.requests.length, 0);
  });

  it('does not read an absolute relativePath, or one through a link that leads out', async () => {
    const space = await workspace(
      new Map([
        [
          '/ws/a/pom.xml',
          `${HEAD}<parent><groupId>x</groupId><artifactId>p</artifactId><version>1</version><relativePath>/etc/pom.xml</relativePath></parent><artifactId>a</artifactId></project>`,
        ],
        [
          '/ws/b/pom.xml',
          `${HEAD}<parent><groupId>x</groupId><artifactId>p</artifactId><version>1</version><relativePath>../linked/pom.xml</relativePath></parent><artifactId>b</artifactId></project>`,
        ],
        [
          '/ws/linked/pom.xml',
          `${HEAD}<groupId>x</groupId><artifactId>p</artifactId><version>1</version></project>`,
        ],
        [
          '/etc/pom.xml',
          `${HEAD}<groupId>x</groupId><artifactId>p</artifactId><version>1</version></project>`,
        ],
      ]),
      { links: new Set(['/ws/linked']) },
    );

    for (const location of ['/ws/a/pom.xml', '/ws/b/pom.xml']) {
      assert.match(
        built(await space.builder.build(loaded(space, location))).notes.join(' '),
        /leads outside/u,
      );
    }

    assert.equal(space.files.reads.includes('/etc/pom.xml'), false);
  });

  it('goes to Central when the default ../pom.xml leaves the workspace, as Maven goes to its repositories', async () => {
    const central = fixtureCentral(path.join(FIXTURES, 'remote'));
    const space = await workspace(
      new Map([
        [
          '/ws/pom.xml',
          `${HEAD}<parent><groupId>org.example.remote</groupId><artifactId>company-parent</artifactId><version>4</version></parent><artifactId>a</artifactId><dependencies>${dependency('zeta')}</dependencies></project>`,
        ],
        [
          '/pom.xml',
          `${HEAD}<groupId>org.example.remote</groupId><artifactId>company-parent</artifactId><version>4</version><properties><zeta.version>from-outside</zeta.version></properties></project>`,
        ],
      ]),
      { central },
    );

    assert.equal(
      byArtifact(await space.builder.build(loaded(space, '/ws/pom.xml')), 'zeta').version?.value,
      '1.0-company',
    );
    assert.equal(space.files.reads.includes('/pom.xml'), false);
  });

  it('never makes a request path of coordinates that are not plain', async () => {
    const space = await workspace(
      new Map([
        [
          '/ws/a/pom.xml',
          `${HEAD}<parent><groupId>../../evil</groupId><artifactId>p</artifactId><version>1</version><relativePath/></parent><artifactId>a</artifactId></project>`,
        ],
        [
          '/ws/b/pom.xml',
          `${HEAD}<parent><groupId>x</groupId><artifactId>p?q=1</artifactId><version>1</version><relativePath/></parent><artifactId>b</artifactId></project>`,
        ],
        [
          '/ws/c/pom.xml',
          `${HEAD}<parent><groupId>x</groupId><artifactId>p</artifactId><version>1/../../2</version><relativePath/></parent><artifactId>c</artifactId></project>`,
        ],
        [
          '/ws/d/pom.xml',
          `${HEAD}<parent><groupId>x</groupId><artifactId>p</artifactId><version>\${revision}</version><relativePath/></parent><artifactId>d</artifactId></project>`,
        ],
        [
          '/ws/e/pom.xml',
          `${HEAD}<parent><groupId>x</groupId><artifactId>p</artifactId><version>1.0-SNAPSHOT</version><relativePath/></parent><artifactId>e</artifactId></project>`,
        ],
        [
          '/ws/f/pom.xml',
          `${HEAD}<parent><groupId>x</groupId><artifactId>p</artifactId><version>[1.0,2.0)</version><relativePath/></parent><artifactId>f</artifactId></project>`,
        ],
      ]),
    );

    for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) {
      const model = built(await space.builder.build(loaded(space, `/ws/${name}/pom.xml`)));
      assert.match(model.notes.join(' '), /could not be read/u, name);
    }

    assert.equal(space.central.requests.length, 0);
  });

  it("asks Central nothing when the user's own settings say their Maven does not", async () => {
    const central = fixtureCentral(path.join(FIXTURES, 'remote'));
    const space = await workspace(fixtureWorkspace(path.join(FIXTURES, 'reactor')), {
      blocked: 'Maven Central is not asked: your Maven settings name a mirror of it.',
      central,
    });
    const lib = await space.builder.build(loaded(space, '/ws/lib/pom.xml'));

    assert.equal(central.requests.length, 0);
    assert.equal(byArtifact(lib, 'guava').version?.value, '31.1-jre');
    assert.match(byArtifact(lib, 'zeta').problem ?? '', /mirror/u);
  });

  it('stops a chain of BOMs that import each other', async () => {
    const bom = (name: string, imports: string): string =>
      `${HEAD}<groupId>x</groupId><artifactId>${name}</artifactId><version>1</version><packaging>pom</packaging><dependencyManagement><dependencies><dependency><groupId>x</groupId><artifactId>${imports}</artifactId><version>1</version><type>pom</type><scope>import</scope></dependency></dependencies></dependencyManagement></project>`;
    const central = new FakeCentral().add('x:b1:1', bom('b1', 'b2')).add('x:b2:1', bom('b2', 'b1'));
    const space = await workspace(
      new Map([
        [
          '/ws/pom.xml',
          `${HEAD}<groupId>x</groupId><artifactId>a</artifactId><version>1</version><dependencyManagement><dependencies><dependency><groupId>x</groupId><artifactId>b1</artifactId><version>1</version><type>pom</type><scope>import</scope></dependency></dependencies></dependencyManagement></project>`,
        ],
      ]),
      { central },
    );

    built(await space.builder.build(loaded(space, '/ws/pom.xml')));
    assert.equal(central.requests.length, 2);
  });

  it('asks Central for at most 200 POMs in one refresh, however many a POM names', async () => {
    const imports = Array.from(
      { length: 300 },
      (_, index) =>
        `<dependency><groupId>x</groupId><artifactId>b${index}</artifactId><version>1</version><type>pom</type><scope>import</scope></dependency>`,
    ).join('');
    const space = await workspace(
      new Map([
        [
          '/ws/pom.xml',
          `${HEAD}<groupId>x</groupId><artifactId>a</artifactId><version>1</version><dependencyManagement><dependencies>${imports}</dependencies></dependencyManagement></project>`,
        ],
      ]),
    );

    built(await space.builder.build(loaded(space, '/ws/pom.xml')));
    assert.ok(space.central.requests.length <= 201, `${space.central.requests.length} requests`);
  });
});
