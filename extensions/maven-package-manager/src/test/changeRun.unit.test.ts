import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { centralPoms } from './support/central';
import type { Plan, PlanInput } from '../extension/changePlan';
import {
  describeShared,
  planConsolidate,
  planInstall,
  planUninstall,
  planUpdate,
  versionPlaceKeys,
} from '../extension/changePlan';
import type { RunPorts } from '../extension/changeRun';
import { reportRun, runPlan } from '../extension/changeRun';
import { consolidationOf } from '../extension/installedPackages';
import type { Discovery } from '../extension/projects';
import { discoverProjects } from '../extension/projects';
import type { InstalledPackage, PackageInstall } from '../shared/model';
import { DiskFiles, FakeCentral } from './support/files';
import { linkOrSkip } from '../../../../src/family/test/support/links';
import { storeHolding } from '../../../../src/family/test/support/holdStorage';

const HEAD =
  '<project xmlns="http://maven.apache.org/POM/4.0.0">\n  <modelVersion>4.0.0</modelVersion>';

const ROOT = `${HEAD}
  <groupId>x</groupId>
  <artifactId>root</artifactId>
  <version>1</version>
  <packaging>pom</packaging>
  <modules>
    <module>lib</module>
    <module>app</module>
  </modules>
  <properties>
    <guava.version>31.1-jre</guava.version>
  </properties>
  <dependencyManagement>
    <dependencies>
      <dependency>
        <groupId>org.apache.commons</groupId>
        <artifactId>commons-lang3</artifactId>
        <version>3.12.0</version>
      </dependency>
    </dependencies>
  </dependencyManagement>
</project>
`;

function module(name: string, dependencies: string): string {
  return `${HEAD}
  <parent>
    <groupId>x</groupId>
    <artifactId>root</artifactId>
    <version>1</version>
  </parent>
  <artifactId>${name}</artifactId>
  <dependencies>
${dependencies}  </dependencies>
</project>
`;
}

function dependency(groupId: string, artifactId: string, version?: string): string {
  return `    <dependency>
      <groupId>${groupId}</groupId>
      <artifactId>${artifactId}</artifactId>
${version === undefined ? '' : `      <version>${version}</version>\n`}    </dependency>
`;
}

const LIB = module(
  'lib',
  dependency('com.google.guava', 'guava', '${guava.version}') +
    dependency('org.apache.commons', 'commons-lang3') +
    dependency('org.slf4j', 'slf4j-api', '2.0.9'),
);
const APP = module(
  'app',
  dependency('com.google.guava', 'guava', '${guava.version}') +
    dependency('org.slf4j', 'slf4j-api', '1.7.36'),
);

describe('changeRun: pom.xml changes on disk', () => {
  let root: string;
  let central: FakeCentral;
  let workspace: string;
  let outside: string;

  const at = (relative: string): string => path.join(workspace, relative);
  const read = (relative: string): string => readFileSync(at(relative), 'utf8');

  function discover(): Promise<Discovery> {
    return discoverProjects(new DiskFiles(workspace), {
      central: centralPoms(central.client),
      settings: {},
    });
  }

  async function input(
    change: (packages: readonly InstalledPackage[]) => readonly InstalledPackage[] = (p) => p,
  ): Promise<PlanInput> {
    const found = await discover();

    return {
      changes: found.changes,
      displayPath: (location) => new DiskFiles(workspace).displayPath(location),
      packages: change(found.packages),
      projects: found.projects,
    };
  }

  function ports(overrides: Partial<RunPorts> = {}): RunPorts {
    return {
      fsPathOf: (location) => location,
      hasUnsavedChanges: () => false,
      log: () => undefined,
      read: discover,
      workspaceFolders: [workspace],
      ...overrides,
    };
  }

  function uris(plan: PlanInput, ...names: string[]): string[] {
    return plan.projects.filter((project) => names.includes(project.name)).map((p) => p.uri);
  }

  beforeEach(() => {
    central = new FakeCentral();
    root = mkdtempSync(path.join(tmpdir(), 'maven-changes-'));
    workspace = path.join(root, 'ws');
    outside = path.join(root, 'home');
    mkdirSync(path.join(workspace, 'lib'), { recursive: true });
    mkdirSync(path.join(workspace, 'app'));
    mkdirSync(outside);
    writeFileSync(at('pom.xml'), ROOT);
    writeFileSync(at('lib/pom.xml'), LIB);
    writeFileSync(at('app/pom.xml'), APP);
  });

  afterEach(() => {
    rmSync(root, { force: true, recursive: true });
  });

  describe('each operation', () => {
    it('Install of a shared property confirms each module, changes only the property, and reads back clean', async () => {
      const state = await input();
      const plan = planInstall(state, {
        id: 'com.google.guava:guava',
        projectUris: uris(state, 'lib'),
        version: '33.0.0-jre',
      });

      assert.equal(plan.shared.length, 1);
      assert.match(
        describeShared(plan),
        /property guava\.version in pom\.xml.*2 projects: app, lib/u,
      );

      const outcome = await runPlan(plan, ports());

      assert.equal(outcome.failure, undefined);
      assert.deepEqual(outcome.differences, []);
      assert.equal(read('pom.xml'), ROOT.replace('31.1-jre', '33.0.0-jre'));
      assert.equal(read('lib/pom.xml'), LIB);
      assert.equal(reportRun('Installing guava', plan, outcome).level, 'information');
    });

    it('Install adds a dependency, without a version when management already gives it', async () => {
      const state = await input();
      const plan = planInstall(state, {
        id: 'org.apache.commons:commons-lang3',
        projectUris: uris(state, 'app'),
        version: '3.12.0',
      });

      // An edit of the one project chosen changes nothing else, so it is not confirmed.
      assert.deepEqual(plan.shared, []);
      const outcome = await runPlan(plan, ports());

      assert.deepEqual(outcome.differences, []);
      assert.match(
        read('app/pom.xml'),
        /<artifactId>commons-lang3<\/artifactId>\n {4}<\/dependency>/u,
      );
    });

    it('changes a POM that starts with a byte-order mark and uses CRLF, and keeps both', async () => {
      const marked = `\uFEFF${LIB.replaceAll('\n', '\r\n')}`;
      writeFileSync(at('lib/pom.xml'), marked);
      const state = await input();
      const outcome = await runPlan(
        planInstall(state, {
          id: 'org.slf4j:slf4j-api',
          projectUris: uris(state, 'lib'),
          version: '2.0.13',
        }),
        ports(),
      );

      assert.equal(outcome.failure, undefined);
      assert.deepEqual(outcome.differences, []);
      assert.equal(read('lib/pom.xml'), marked.replace('2.0.9', '2.0.13'));
    });

    it('Uninstall removes the declaration and nothing else', async () => {
      const state = await input();
      const outcome = await runPlan(
        planUninstall(state, { id: 'org.slf4j:slf4j-api', projectUris: uris(state, 'lib') }),
        ports(),
      );

      assert.deepEqual(outcome.differences, []);
      assert.equal(
        read('lib/pom.xml'),
        LIB.replace(dependency('org.slf4j', 'slf4j-api', '2.0.9'), ''),
      );
    });

    it('Update and Update all move each declaration where it is set, the shared one once', async () => {
      const withUpdates = (packages: readonly InstalledPackage[]): InstalledPackage[] =>
        packages.map((entry) => ({
          ...entry,
          installs: entry.installs.map((install) =>
            entry.id === 'com.google.guava:guava'
              ? { ...install, updateVersion: '33.0.0-jre' }
              : entry.id === 'org.slf4j:slf4j-api'
                ? { ...install, updateVersion: '2.0.13' }
                : install,
          ),
        }));
      const state = await input(withUpdates);
      const plan = planUpdate(state, {
        ids: ['com.google.guava:guava', 'org.slf4j:slf4j-api'],
        projectUris: state.projects.map((project) => project.uri),
      });

      assert.deepEqual(
        plan.steps.map((step) => [step.displayPath, step.edits.length]),
        [
          ['app/pom.xml', 1],
          ['lib/pom.xml', 1],
          ['pom.xml', 1],
        ],
      );

      const outcome = await runPlan(plan, ports());

      assert.deepEqual(outcome.differences, []);
      assert.match(read('pom.xml'), /33\.0\.0-jre/u);
      assert.match(read('lib/pom.xml'), /2\.0\.13/u);
      assert.match(read('app/pom.xml'), /2\.0\.13/u);
    });

    describe('holds', () => {
      const GUAVA = 'com.google.guava:guava';
      const LANG = 'org.apache.commons:commons-lang3';
      const SLF4J = 'org.slf4j:slf4j-api';
      const withUpdates = (packages: readonly InstalledPackage[]): InstalledPackage[] =>
        packages.map((entry) => ({
          ...entry,
          installs: entry.installs.map((install) => ({
            ...install,
            updateVersion:
              entry.id === GUAVA ? '33.0.0-jre' : entry.id === LANG ? '3.14.0' : '2.0.13',
          })),
        }));

      async function heldIn(
        project: string,
        id: string,
      ): Promise<PlanInput & { readonly all: string[] }> {
        const state = await input(withUpdates);
        const [held] = uris(state, project);

        return {
          ...state,
          all: state.projects.map((entry) => entry.uri),
          isHeld: (projectUri, name) => projectUri === held && name === id,
        };
      }

      it('leaves a property alone when it also sets a held declaration in another project', async () => {
        const state = await heldIn('app', GUAVA);
        const plan = planUpdate(state, { ids: [GUAVA], projectUris: uris(state, 'lib') });

        assert.deepEqual(plan.steps, []);
        assert.deepEqual(plan.expectations, []);
        assert.match(
          plan.skipped[0]?.reason ?? '',
          /property guava\.version .*also sets com\.google\.guava:guava, which is held in app/u,
        );
        assert.equal(plan.skipped[0]?.project, 'lib');
      });

      it('leaves the held declaration out of Update all and Consolidate, saying so', async () => {
        const state = await heldIn('app', GUAVA);

        for (const plan of [
          planUpdate(state, { ids: [GUAVA], projectUris: state.all }),
          planConsolidate(state, { ids: [GUAVA], projectUris: state.all }),
        ]) {
          assert.deepEqual(plan.steps, []);
        }

        assert.deepEqual(
          planUpdate(state, { ids: [GUAVA], projectUris: state.all })
            .skipped.map(
              (skip) =>
                `${skip.project ?? ''}: ${skip.reason.startsWith('It is held') ? 'held' : 'shares'}`,
            )
            .sort(),
          ['app: held', 'lib: shares'],
        );
      });

      it("leaves a parent's management alone when it also sets a held declaration", async () => {
        writeFileSync(
          at('app/pom.xml'),
          module('app', dependency('org.apache.commons', 'commons-lang3')),
        );
        const state = await heldIn('app', LANG);
        const plan = planUpdate(state, { ids: [LANG], projectUris: uris(state, 'lib') });

        assert.deepEqual(plan.steps, []);
        assert.match(plan.skipped[0]?.reason ?? '', /which is held in app/u);

        const released = planUpdate(
          { ...state, isHeld: () => false },
          {
            ids: [LANG],
            projectUris: uris(state, 'lib'),
          },
        );

        assert.deepEqual(
          released.steps.map((step) => step.displayPath),
          ['pom.xml'],
        );
      });

      it('still updates a declaration of the same artifact that sets its own version', async () => {
        const state = await heldIn('app', SLF4J);
        const plan = planUpdate(state, { ids: [SLF4J], projectUris: state.all });

        assert.deepEqual(
          plan.steps.map((step) => step.displayPath),
          ['lib/pom.xml'],
        );
        assert.ok(plan.expectations.every((expectation) => expectation.projectName === 'lib'));
      });

      it('leaves a property alone that a held compound version is built from', async () => {
        writeFileSync(
          at('pom.xml'),
          ROOT.replace(
            '<guava.version>',
            '<netty.version>4.1.100</netty.version>\n    <guava.version>',
          ),
        );
        writeFileSync(
          at('app/pom.xml'),
          module('app', dependency('io.netty', 'netty-all', '${netty.version}.Final')),
        );
        writeFileSync(
          at('lib/pom.xml'),
          module('lib', dependency('io.netty', 'netty-codec', '${netty.version}')),
        );
        const state = await heldIn('app', 'io.netty:netty-all');
        const request = { ids: ['io.netty:netty-codec'], projectUris: uris(state, 'lib') };
        const plan = planUpdate(state, request);

        assert.deepEqual(plan.steps, []);
        assert.match(
          plan.skipped[0]?.reason ?? '',
          /property netty\.version .*also sets io\.netty:netty-all, which is held in app/u,
        );
        assert.deepEqual(
          planUpdate({ ...state, isHeld: () => false }, request).steps.map(
            (step) => step.displayPath,
          ),
          ['pom.xml'],
        );
      });

      it('leaves a property alone that a BOM is imported at, when the BOM sets a held one', async () => {
        central.add(
          'x:bom:1',
          `${HEAD}\n  <groupId>x</groupId>\n  <artifactId>bom</artifactId>\n  <version>1</version>\n  <packaging>pom</packaging>\n  <dependencyManagement>\n  <dependencies>\n${dependency('g', 'a', '1.0')}  </dependencies>\n  </dependencyManagement>\n</project>\n`,
        );
        writeFileSync(
          at('pom.xml'),
          ROOT.replace(
            '<guava.version>',
            '<stack.version>1</stack.version>\n    <guava.version>',
          ).replace(
            '    </dependencies>\n  </dependencyManagement>',
            '      <dependency>\n        <groupId>x</groupId>\n        <artifactId>bom</artifactId>\n        <version>${stack.version}</version>\n        <type>pom</type>\n        <scope>import</scope>\n      </dependency>\n    </dependencies>\n  </dependencyManagement>',
          ),
        );
        writeFileSync(at('app/pom.xml'), module('app', dependency('g', 'a')));
        writeFileSync(at('lib/pom.xml'), module('lib', dependency('g', 'b', '${stack.version}')));
        const state = await heldIn('app', 'g:a');
        const request = { ids: ['g:b'], projectUris: uris(state, 'lib') };
        const plan = planUpdate(state, request);

        assert.equal(planUpdate({ ...state, isHeld: () => false }, request).steps.length, 1);
        assert.deepEqual(plan.steps, []);
        assert.match(
          plan.skipped[0]?.reason ?? '',
          /property stack\.version .*g:a, which is held in app/u,
        );
        // The shared edit names the project the BOM's version reaches, too.
        assert.deepEqual(
          state.packages
            .find((entry) => entry.id === 'g:b')
            ?.installs.flatMap((install) => install.sharedWith ?? []),
          ['app'],
        );
      });

      it('leaves a property alone that is set two parents up, when it sets a held one', async () => {
        writeFileSync(at('pom.xml'), ROOT.replace('<module>app</module>', '<module>mid</module>'));
        mkdirSync(at('mid/app'), { recursive: true });
        writeFileSync(
          at('mid/pom.xml'),
          module('mid', '').replace(
            '<dependencies>\n  </dependencies>',
            '<packaging>pom</packaging>\n  <modules>\n    <module>app</module>\n  </modules>',
          ),
        );
        writeFileSync(
          at('mid/app/pom.xml'),
          APP.replace('<artifactId>root</artifactId>', '<artifactId>mid</artifactId>'),
        );
        rmSync(at('app'), { force: true, recursive: true });
        const state = await heldIn('app', GUAVA);
        const request = { ids: [GUAVA], projectUris: uris(state, 'lib') };
        const plan = planUpdate(state, request);

        assert.ok(uris(state, 'app').length === 1, 'app is found under mid');
        assert.equal(planUpdate({ ...state, isHeld: () => false }, request).steps.length, 1);
        assert.deepEqual(plan.steps, []);
        assert.match(plan.skipped[0]?.reason ?? '', /held in app/u);
      });

      it('marks every declaration a held one shares an edit with as held through it', async () => {
        writeFileSync(
          at('pom.xml'),
          ROOT.replace(
            '<guava.version>',
            '<netty.version>4.1.100</netty.version>\n    <guava.version>',
          ),
        );
        writeFileSync(
          at('app/pom.xml'),
          module('app', dependency('io.netty', 'netty-all', '${netty.version}.Final')),
        );
        writeFileSync(
          at('lib/pom.xml'),
          module(
            'lib',
            dependency('io.netty', 'netty-codec', '${netty.version}') +
              dependency('org.slf4j', 'slf4j-api', '2.0.9'),
          ),
        );
        const state = await input();
        const store = await storeHolding((name) => name, 'io.netty:netty-all', uris(state, 'app'));
        const marked = store.markBy(state.packages, (id, install) =>
          versionPlaceKeys(state.changes, id, install),
        );
        const held = (id: string) =>
          marked.find((entry) => entry.id === id)?.installs.map((install) => install.held ?? false);

        assert.deepEqual(held('io.netty:netty-all'), ['here']);
        assert.deepEqual(held('io.netty:netty-codec'), ['shared']);
        assert.deepEqual(held('org.slf4j:slf4j-api'), [false]);
      });

      it('lets Install set a held declaration: it is an explicit choice', async () => {
        const state = await heldIn('app', SLF4J);
        const plan = planInstall(state, {
          id: SLF4J,
          projectUris: uris(state, 'app'),
          version: '2.0.13',
        });

        assert.deepEqual(
          plan.steps.map((step) => step.displayPath),
          ['app/pom.xml'],
        );
      });
    });

    it('Consolidate brings each declaration to the highest version in use', async () => {
      const state = await input();
      const plan = planConsolidate(state, {
        ids: ['org.slf4j:slf4j-api'],
        projectUris: state.projects.map((project) => project.uri),
      });
      const outcome = await runPlan(plan, ports());

      assert.deepEqual(outcome.differences, []);
      assert.equal(read('app/pom.xml'), APP.replace('1.7.36', '2.0.9'));
      assert.equal(read('lib/pom.xml'), LIB);
    });

    it('refuses an inherited removal and a BOM change in the plan, with the reasons', async () => {
      writeFileSync(
        at('pom.xml'),
        ROOT.replace(
          '</project>',
          `  <dependencies>\n${dependency('junit', 'junit', '4.13.2')}  </dependencies>\n</project>`,
        ),
      );
      const state = await input();
      const plan = planUninstall(state, { id: 'junit:junit', projectUris: uris(state, 'lib') });

      assert.equal(plan.steps.length, 0);
      assert.match(plan.skipped[0]?.reason ?? '', /inherited from pom\.xml/u);
      assert.equal(
        reportRun('Removing junit', plan, await runPlan(plan, ports())).level,
        'warning',
      );
    });
  });

  describe('hostile input', () => {
    it('writes nothing through a pom.xml that became a link after the plan', async function () {
      const state = await input();
      const plan = planInstall(state, {
        id: 'org.slf4j:slf4j-api',
        projectUris: uris(state, 'lib'),
        version: '2.0.13',
      });
      const victim = path.join(outside, 'pom.xml');
      writeFileSync(victim, LIB);
      rmSync(at('lib/pom.xml'));
      linkOrSkip(this, victim, at('lib/pom.xml'));

      const outcome = await runPlan(plan, ports());

      assert.match(outcome.failure ?? '', /symbolic link/u);
      assert.equal(readFileSync(victim, 'utf8'), LIB);
    });

    it('writes nothing into a folder that became a link out of the workspace', async function () {
      const state = await input();
      const plan = planInstall(state, {
        id: 'org.slf4j:slf4j-api',
        projectUris: uris(state, 'lib'),
        version: '2.0.13',
      });
      const elsewhere = path.join(outside, 'lib');
      renameSync(at('lib'), elsewhere);
      linkOrSkip(this, elsewhere, at('lib'), 'dir');

      const outcome = await runPlan(plan, ports());

      assert.match(outcome.failure ?? '', /not inside a workspace folder/u);
      assert.equal(readFileSync(path.join(elsewhere, 'pom.xml'), 'utf8'), LIB);
    });

    it('never writes through a file swapped for a link between the check and the write', async function () {
      const state = await input();
      const plan = planInstall(state, {
        id: 'org.slf4j:slf4j-api',
        projectUris: uris(state, 'lib'),
        version: '2.0.13',
      });
      const victim = path.join(outside, 'pom.xml');
      writeFileSync(victim, LIB);
      let swapped = false;
      // The unsaved-changes question is the last check before the write: the swap happens there.
      const swap = (): boolean => {
        if (!swapped) {
          swapped = true;
          rmSync(at('lib/pom.xml'));
          linkOrSkip(this, victim, at('lib/pom.xml'));
        }

        return false;
      };

      await runPlan(plan, ports({ hasUnsavedChanges: swap }));

      assert.ok(swapped);
      assert.equal(readFileSync(victim, 'utf8'), LIB, 'the file the link pointed at is untouched');
    });

    it('refuses a file changed since the plan, and puts back what it already wrote', async () => {
      const state = await input();
      const plan = planConsolidate(state, {
        ids: ['org.slf4j:slf4j-api'],
        projectUris: state.projects.map((project) => project.uri),
      });
      const withAdd = planInstall(state, {
        id: 'commons-io:commons-io',
        projectUris: uris(state, 'app', 'lib'),
        version: '2.16.1',
      });

      assert.deepEqual(
        withAdd.steps.map((step) => step.displayPath),
        ['app/pom.xml', 'lib/pom.xml'],
      );
      writeFileSync(at('lib/pom.xml'), `${LIB}<!-- edited by hand -->\n`);

      const outcome = await runPlan(withAdd, ports());

      assert.match(outcome.failure ?? '', /lib\/pom\.xml changed after this change was planned/u);
      assert.match(outcome.failure ?? '', /put back/u);
      assert.equal(read('app/pom.xml'), APP, 'the file written first is put back byte for byte');
      assert.equal(read('lib/pom.xml'), `${LIB}<!-- edited by hand -->\n`);
      assert.equal(reportRun('Installing', withAdd, outcome).level, 'error');
      assert.equal(plan.steps.length, 1);
    });

    it('puts every file back when the editor refuses part-way through a change of several files', async () => {
      const state = await input();
      const plan = planInstall(state, {
        id: 'commons-io:commons-io',
        projectUris: uris(state, 'app', 'lib'),
        version: '2.16.1',
      });
      // A second step the editor will refuse, though the file is as planned: its plan is altered.
      const broken: Plan = {
        ...plan,
        steps: plan.steps.map((step, index) =>
          index === 1
            ? {
                ...step,
                edits: [
                  ...step.edits,
                  {
                    affects: [],
                    description: 'nothing',
                    edit: { kind: 'setProperty', name: 'missing', value: '1' },
                  },
                ],
              }
            : step,
        ),
      };

      const outcome = await runPlan(broken, ports());

      assert.match(outcome.failure ?? '', /lib\/pom\.xml: It has no <properties> to change\./u);
      assert.equal(read('app/pom.xml'), APP);
      assert.equal(read('lib/pom.xml'), LIB);
    });

    it('refuses a file with unsaved changes in the editor', async () => {
      const state = await input();
      const plan = planInstall(state, {
        id: 'org.slf4j:slf4j-api',
        projectUris: uris(state, 'lib'),
        version: '2.0.13',
      });
      const outcome = await runPlan(plan, ports({ hasUnsavedChanges: () => true }));

      assert.match(outcome.failure ?? '', /unsaved changes/u);
      assert.equal(read('lib/pom.xml'), LIB);
    });

    it('two changes planned at once: the second sees the first and refuses, leaving it whole', async () => {
      const state = await input();
      const first = planInstall(state, {
        id: 'org.slf4j:slf4j-api',
        projectUris: uris(state, 'lib'),
        version: '2.0.13',
      });
      const second = planInstall(state, {
        id: 'org.slf4j:slf4j-api',
        projectUris: uris(state, 'lib'),
        version: '2.0.12',
      });
      const [one, two] = await Promise.all([runPlan(first, ports()), runPlan(second, ports())]);

      // However the two interleave, one wins whole and the other changes nothing.
      const failures = [one.failure, two.failure].filter(Boolean);
      assert.equal(failures.length, 1);
      assert.match(read('lib/pom.xml'), /<version>2\.0\.1[23]<\/version>/u);
      assert.equal(read('lib/pom.xml'), LIB.replace('2.0.9', one.failure ? '2.0.12' : '2.0.13'));
    });

    it('says when the read-back finds a version other than the one written', async () => {
      const state = await input();
      const plan = planInstall(state, {
        id: 'com.google.guava:guava',
        projectUris: uris(state, 'lib'),
        version: '33.0.0-jre',
      });
      mkdirSync(at('.mvn'));
      writeFileSync(at('.mvn/maven.config'), '-Dguava.version=30.0-jre\n');

      const outcome = await runPlan(plan, ports());

      assert.equal(outcome.failure, undefined);
      assert.match(
        outcome.differences.join(' '),
        /guava is 30\.0-jre in lib after the change, not 33\.0\.0-jre/u,
      );
      assert.equal(reportRun('Installing guava', plan, outcome).level, 'warning');
    });

    it('stops between files when cancelled, and keeps the files already written', async () => {
      const state = await input();
      const plan = planInstall(state, {
        id: 'commons-io:commons-io',
        projectUris: uris(state, 'app', 'lib'),
        version: '2.16.1',
      });
      let asked = 0;
      const outcome = await runPlan(plan, ports({ cancelled: () => asked++ > 0 }));

      assert.equal(outcome.notRun, 1);
      assert.match(read('app/pom.xml'), /commons-io/u);
      assert.equal(read('lib/pom.xml'), LIB);
      assert.match(
        reportRun('Installing', plan, outcome).message,
        /Stopped because you cancelled/u,
      );
    });
  });
});

describe('consolidationOf', () => {
  const at = (version: string | undefined): PackageInstall =>
    ({ version }) as unknown as PackageInstall;

  it('chooses the highest version in use, and nothing when one version is in use', () => {
    assert.deepEqual(consolidationOf([at('1.7.36'), at('2.0.9'), at(undefined)]), {
      kind: 'needed',
      version: '2.0.9',
    });
    assert.equal(consolidationOf([at('1.0'), at('1.0.0')]), undefined);
    assert.equal(consolidationOf([at('[1.0,2.0)'), at('1.5')]), undefined);
  });

  it('does not make different flavours one', () => {
    assert.equal(consolidationOf([at('31.1-jre'), at('33.0.0-android')])?.kind, 'unavailable');
  });
});
