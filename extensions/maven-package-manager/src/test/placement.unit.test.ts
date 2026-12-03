import assert from 'node:assert/strict';

import { centralPoms } from './support/central';
import { installKey } from '../extension/placement';
import type { Discovery } from '../extension/projects';
import { discoverProjects } from '../extension/projects';
import type { PackageInstall } from '../shared/model';
import { FakeCentral, MemoryFiles } from './support/files';

const HEAD =
  '<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion>';

function pom(coordinates: string, body = '', parent?: string): string {
  const [groupId, artifactId, version] = coordinates.split(':');
  const parentText = parent
    ? (() => {
        const [pg, pa, pv] = parent.split(':');
        return `<parent><groupId>${pg}</groupId><artifactId>${pa}</artifactId><version>${pv}</version></parent>`;
      })()
    : '';

  return `${HEAD}\n${parentText}<groupId>${groupId}</groupId><artifactId>${artifactId}</artifactId><version>${version}</version>\n${body}\n</project>\n`;
}

function dependency(coordinates: string): string {
  const [groupId, artifactId, version] = coordinates.split(':');
  return `<dependency><groupId>${groupId}</groupId><artifactId>${artifactId}</artifactId>${version === undefined ? '' : `<version>${version}</version>`}</dependency>`;
}

const dependencies = (...items: string[]): string =>
  `<dependencies>\n${items.map(dependency).join('\n')}\n</dependencies>`;

async function discover(
  contents: ReadonlyMap<string, string>,
  central = new FakeCentral(),
): Promise<Discovery> {
  return discoverProjects(new MemoryFiles(contents), {
    central: centralPoms(central.client),
    settings: {},
  });
}

const ids = new WeakMap<PackageInstall, string>();

function installOf(found: Discovery, id: string, projectName: string): PackageInstall {
  const install = found.packages
    .find((entry) => entry.id === id)
    ?.installs.find((candidate) => candidate.projectName === projectName && !candidate.profile);
  assert.ok(install, `${id} in ${projectName}`);
  ids.set(install, id);
  return install;
}

function keyOf(install: PackageInstall): string {
  return installKey(ids.get(install) ?? '', install);
}

/** A reactor: a root that sets guava.version and manages commons-lang3, and two modules. */
function reactor(rootBody = '', libBody = '', appBody = ''): Map<string, string> {
  return new Map([
    [
      '/ws/pom.xml',
      pom(
        'x:root:1',
        `<packaging>pom</packaging><modules><module>lib</module><module>app</module></modules>
<properties>
<guava.version>31.1-jre</guava.version>
</properties>
<dependencyManagement>${dependencies('org.apache.commons:commons-lang3:3.12.0')}</dependencyManagement>
${rootBody}`,
      ),
    ],
    [
      '/ws/lib/pom.xml',
      pom(
        'x:lib:1',
        `${dependencies('com.google.guava:guava:${guava.version}', 'org.apache.commons:commons-lang3', 'org.slf4j:slf4j-api:2.0.9')}${libBody}`,
        'x:root:1',
      ),
    ],
    [
      '/ws/app/pom.xml',
      pom(
        'x:app:1',
        `${dependencies('com.google.guava:guava:${guava.version}', 'org.apache.commons:commons-lang3')}${appBody}`,
        'x:root:1',
      ),
    ],
  ]);
}

describe('placement: where an edit goes', () => {
  it('places a literal version in the dependency, changing that project alone', async () => {
    const found = await discover(reactor());
    const install = installOf(found, 'org.slf4j:slf4j-api', 'lib');
    const target = found.changes.versions.get(keyOf(install));

    assert.equal(install.changeBlockedReason, undefined);
    assert.deepEqual(install.sharedWith, []);
    assert.equal(target?.kind, 'dependency');
    assert.equal(target?.location, '/ws/lib/pom.xml');
  });

  it("places a property's version at its definition, and names every module it changes", async () => {
    const found = await discover(reactor());
    const lib = installOf(found, 'com.google.guava:guava', 'lib');
    const app = installOf(found, 'com.google.guava:guava', 'app');
    const target = found.changes.versions.get(keyOf(lib));

    assert.equal(target?.kind, 'property');
    assert.equal(target?.location, '/ws/pom.xml');
    assert.deepEqual(
      target?.affects.map((project) => project.projectName),
      ['app', 'lib'],
    );
    assert.deepEqual(lib.sharedWith, ['app']);
    assert.deepEqual(app.sharedWith, ['lib']);
    assert.match(target?.description ?? '', /property guava\.version in pom\.xml/u);
  });

  it("places a managed version in the parent's dependencyManagement in the workspace", async () => {
    const found = await discover(reactor());
    const lib = installOf(found, 'org.apache.commons:commons-lang3', 'lib');
    const target = found.changes.versions.get(keyOf(lib));

    assert.equal(target?.kind, 'dependency');
    assert.equal(target?.location, '/ws/pom.xml');
    assert.equal(target?.kind === 'dependency' ? target.dependency.section : '', 'managed');
    assert.deepEqual(lib.sharedWith, ['app']);
  });

  it('places an inherited dependency in the parent that declares it', async () => {
    const found = await discover(reactor(dependencies('junit:junit:4.13.2')));
    const lib = installOf(found, 'junit:junit', 'lib');

    assert.equal(found.changes.versions.get(keyOf(lib))?.location, '/ws/pom.xml');
    assert.deepEqual(lib.sharedWith, ['app', 'root']);
  });

  describe('a property used in a way the editor cannot see', () => {
    it('refuses a property a plugin also uses', async () => {
      const found = await discover(
        reactor(
          '<build><plugins><plugin><groupId>p</groupId><artifactId>q</artifactId><configuration><x>${guava.version}</x></configuration></plugin></plugins></build>',
        ),
      );
      const lib = installOf(found, 'com.google.guava:guava', 'lib');

      assert.match(
        lib.changeBlockedReason ?? '',
        /also used in pom\.xml line \d+, outside a dependency's version/u,
      );
      assert.equal(found.changes.versions.get(keyOf(lib)), undefined);
    });

    it("refuses a property a profile's property is built from", async () => {
      const found = await discover(
        reactor(
          '',
          '',
          '<profiles><profile><id>p</id><properties><other>${guava.version}</other></properties></profile></profiles>',
        ),
      );

      assert.match(
        installOf(found, 'com.google.guava:guava', 'lib').changeBlockedReason ?? '',
        /also used in app\/pom\.xml line/u,
      );
    });

    it("refuses a property another module's plugin dependency uses", async () => {
      const found = await discover(
        reactor(
          '',
          '<build><plugins><plugin><groupId>p</groupId><artifactId>q</artifactId><dependencies><dependency><groupId>g</groupId><artifactId>a</artifactId><version>${guava.version}</version></dependency></dependencies></plugin></plugins></build>',
        ),
      );

      assert.match(
        installOf(found, 'com.google.guava:guava', 'app').changeBlockedReason ?? '',
        /also used in lib\/pom\.xml line/u,
      );
    });

    it('refuses a property even when the other use is inside a comment', async () => {
      const found = await discover(reactor('<!-- keep ${guava.version} in step with the BOM -->'));

      assert.ok(installOf(found, 'com.google.guava:guava', 'lib').changeBlockedReason);
    });

    it('accepts a property used again by a dependency of a profile', async () => {
      const found = await discover(
        reactor(
          '',
          `<profiles><profile><id>p</id>${dependencies('com.google.guava:guava-testlib:${guava.version}')}</profile></profiles>`,
        ),
      );
      const app = installOf(found, 'com.google.guava:guava', 'app');

      assert.equal(app.changeBlockedReason, undefined);
      assert.deepEqual(app.sharedWith, ['lib']);
    });

    it('names a dependency whose version is two properties, which the edit would change too', async () => {
      const found = await discover(
        reactor().set(
          '/ws/app/pom.xml',
          pom(
            'x:app:1',
            `${dependencies('com.google.guava:guava:${guava.version}', 'g:composite:${guava.version}-${x}')}<properties><x>1</x></properties>`,
            'x:root:1',
          ),
        ),
      );
      const composite = installOf(found, 'g:composite', 'app');
      const lib = installOf(found, 'com.google.guava:guava', 'lib');

      assert.match(composite.changeBlockedReason ?? '', /more than one property/u);
      assert.deepEqual(lib.sharedWith, ['app']);
    });
  });

  describe('refused, with the reason', () => {
    it('refuses a version a BOM manages', async () => {
      const central = new FakeCentral().add(
        'org.example:bom:1',
        pom(
          'org.example:bom:1',
          `<packaging>pom</packaging><dependencyManagement>${dependencies('com.fasterxml:jackson:2.15.0')}</dependencyManagement>`,
        ),
      );
      const found = await discover(
        new Map([
          [
            '/ws/pom.xml',
            pom(
              'x:a:1',
              `<dependencyManagement><dependencies><dependency><groupId>org.example</groupId><artifactId>bom</artifactId><version>1</version><type>pom</type><scope>import</scope></dependency></dependencies></dependencyManagement>${dependencies('com.fasterxml:jackson')}`,
            ),
          ],
        ]),
        central,
      );
      const install = installOf(found, 'com.fasterxml:jackson', 'a');

      assert.match(install.changeBlockedReason ?? '', /BOM org\.example:bom:1/u);
      assert.equal(found.changes.versions.get(keyOf(install)), undefined);
    });

    it('refuses a version a parent outside the workspace manages or sets', async () => {
      const central = new FakeCentral().add(
        'org.example:parent:1',
        pom(
          'org.example:parent:1',
          `<packaging>pom</packaging><properties><lib.version>1.0</lib.version></properties><dependencyManagement>${dependencies('g:managed:2.0')}</dependencyManagement>`,
        ),
      );
      const found = await discover(
        new Map([
          [
            '/ws/pom.xml',
            pom(
              'x:a:1',
              dependencies('g:managed', 'g:byproperty:${lib.version}'),
              'org.example:parent:1',
            ).replace('</version></parent>', '</version><relativePath/></parent>'),
          ],
        ]),
        central,
      );

      assert.match(
        installOf(found, 'g:managed', 'a').changeBlockedReason ?? '',
        /parent org\.example:parent:1, which is outside the workspace/u,
      );
      assert.match(
        installOf(found, 'g:byproperty', 'a').changeBlockedReason ?? '',
        /parent org\.example:parent:1, which is outside the workspace/u,
      );
    });

    it('refuses a property .mvn/maven.config sets', async () => {
      const contents = reactor();
      contents.set('/ws/.mvn/maven.config', '-Dguava.version=32.0-jre\n');
      const found = await discover(contents);

      assert.match(
        installOf(found, 'com.google.guava:guava', 'lib').changeBlockedReason ?? '',
        /\.mvn\/maven\.config/u,
      );
    });

    it('refuses a property no POM sets, a range and a property built from another', async () => {
      const found = await discover(
        new Map([
          [
            '/ws/pom.xml',
            pom(
              'x:a:1',
              `<properties><base>1</base><built>\${base}.0</built></properties>${dependencies('g:unset:${nope}', 'g:range:[1.0,2.0)', 'g:built:${built}')}`,
            ),
          ],
        ]),
      );

      assert.ok(installOf(found, 'g:unset', 'a').changeBlockedReason);
      assert.match(installOf(found, 'g:range', 'a').changeBlockedReason ?? '', /range/u);
      assert.match(installOf(found, 'g:built', 'a').changeBlockedReason ?? '', /other properties/u);
    });
  });

  describe('removal', () => {
    it("removes a project's own declaration, and refuses an inherited one with where it is", async () => {
      const found = await discover(reactor(dependencies('junit:junit:4.13.2')));
      const own = installOf(found, 'org.slf4j:slf4j-api', 'lib');
      const inherited = installOf(found, 'junit:junit', 'lib');

      assert.equal(own.removeBlockedReason, undefined);
      assert.equal(found.changes.removals.get(keyOf(own))?.location, '/ws/lib/pom.xml');
      assert.match(inherited.removeBlockedReason ?? '', /inherited from pom\.xml/u);
      assert.equal(found.changes.removals.get(keyOf(inherited)), undefined);
    });
  });
});
