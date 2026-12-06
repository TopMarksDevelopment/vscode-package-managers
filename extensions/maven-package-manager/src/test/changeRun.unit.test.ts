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
} from '../extension/changePlan';
import type { HoldCheckPorts } from '../extension/holdCheck';
import {
  holdCheckPorts,
  holdId,
  HoldCheckStopped,
  LatestCheck,
  MAX_MARK_PROBES,
  placesReachingHolds,
  planHeldWithProgress,
  planWithHolds,
  withoutHold,
} from '../extension/holdCheck';
import { MAX_REMOTE_POMS, RemotePoms } from '../extension/pomResolver';
import { installKey } from '../extension/placement';
import type { RunPorts } from '../extension/changeRun';
import type { RepositoryPoms } from '../extension/repositoryPoms';
import { reportRun, runPlan } from '../extension/changeRun';
import { consolidationOf } from '../extension/installedPackages';
import type { Discovery } from '../extension/projects';
import { discoverProjects } from '../extension/projects';
import type { InstalledPackage, PackageInstall } from '../shared/model';
import { DiskFiles, FakeCentral } from './support/files';
import { linkOrSkip } from '../../../../src/family/test/support/links';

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
      const updated = (packages: readonly InstalledPackage[]): InstalledPackage[] =>
        packages.map((entry) => ({
          ...entry,
          installs: entry.installs.map((install) => ({
            ...install,
            updateVersion:
              entry.id === GUAVA ? '33.0.0-jre' : entry.id === LANG ? '3.14.0' : '2.0.13',
          })),
        }));
      const bomPom = (artifactId: string, managed: string, extra = ''): string =>
        `${HEAD}\n  <groupId>x</groupId>\n  <artifactId>${artifactId}</artifactId>\n  <version>1</version>\n  <packaging>pom</packaging>\n${extra}  <dependencyManagement>\n    <dependencies>\n${managed}    </dependencies>\n  </dependencyManagement>\n</project>\n`;
      const importOf = (artifactId: string, version: string): string =>
        `      <dependency>\n        <groupId>x</groupId>\n        <artifactId>${artifactId}</artifactId>\n        <version>${version}</version>\n        <type>pom</type>\n        <scope>import</scope>\n      </dependency>\n`;
      const withProperty = (text: string, name: string, value: string): string =>
        text.replace('<guava.version>', `<${name}>${value}</${name}>\n    <guava.version>`);
      const withImport = (text: string, entry: string): string =>
        text.replace(
          '    </dependencies>\n  </dependencyManagement>',
          `${entry}    </dependencies>\n  </dependencyManagement>`,
        );

      interface Checked {
        readonly checked: Plan;
        /** The same plan with only the held declaration's own move left out: no check. */
        readonly unchecked: Plan;
      }

      function checkPorts(
        isHeld: HoldCheckPorts['isHeld'],
        options: {
          readonly blocked?: string;
          readonly central?: RepositoryPoms;
          readonly keptOnly?: boolean;
        } = {},
      ): HoldCheckPorts {
        return holdCheckPorts({
          central: options.central ?? centralPoms(central.client),
          files: new DiskFiles(workspace),
          isHeld,
          keptOnly: options.keptOnly ?? false,
          settings: options.blocked === undefined ? {} : { blocked: options.blocked },
        });
      }

      async function plan(
        held:
          | { readonly id: string; readonly project: string }
          | readonly { readonly id: string; readonly project: string }[],
        build: (input: PlanInput, projectUris: (...names: string[]) => string[]) => Plan,
        wrap: (ports: HoldCheckPorts) => HoldCheckPorts = (ports) => ports,
      ): Promise<Checked> {
        const found = await discover();
        const state: PlanInput = {
          changes: found.changes,
          displayPath: (location) => new DiskFiles(workspace).displayPath(location),
          packages: updated(found.packages),
          projects: found.projects,
        };
        const projectUris = (...names: string[]): string[] => uris(state, ...names);
        const holds = (Array.isArray(held) ? held : [held]) as readonly {
          readonly id: string;
          readonly project: string;
        }[];
        const isHeld = (projectUri: string, id: string): boolean =>
          holds.some((hold) => hold.id === id && projectUris(hold.project).includes(projectUri));

        return {
          checked: await planWithHolds(
            (input) => build(input, projectUris),
            state,
            wrap(checkPorts(isHeld)),
          ),
          unchecked: build({ ...state, isHeld }, projectUris),
        };
      }

      function assertHeldBack({ checked, unchecked }: Checked, heldIn: RegExp): void {
        assert.ok(unchecked.steps.length > 0, 'without the check, the edit would be made');
        assert.deepEqual(checked.steps, []);
        assert.match(checked.skipped.map((skip) => skip.reason).join('\n'), heldIn);
      }

      it('keeps a property a held declaration uses in another module', async () => {
        assertHeldBack(
          await plan({ id: GUAVA, project: 'app' }, (input, at) =>
            planUpdate(input, { ids: [GUAVA], projectUris: at('lib') }),
          ),
          /property guava\.version .*would also change com\.google\.guava:guava, which is held in app/u,
        );
      });

      it("keeps a parent's management a held declaration inherits", async () => {
        writeFileSync(
          at('app/pom.xml'),
          module('app', dependency('org.apache.commons', 'commons-lang3')),
        );
        assertHeldBack(
          await plan({ id: LANG, project: 'app' }, (input, at) =>
            planUpdate(input, { ids: [LANG], projectUris: at('lib') }),
          ),
          /which is held in app/u,
        );
      });

      it('keeps a property a held compound version is built from', async () => {
        writeFileSync(at('pom.xml'), withProperty(ROOT, 'netty.version', '4.1.100'));
        writeFileSync(
          at('app/pom.xml'),
          module('app', dependency('io.netty', 'netty-all', '${netty.version}.Final')),
        );
        writeFileSync(
          at('lib/pom.xml'),
          module('lib', dependency('io.netty', 'netty-codec', '${netty.version}')),
        );
        assertHeldBack(
          await plan({ id: 'io.netty:netty-all', project: 'app' }, (input, at) =>
            planUpdate(input, { ids: ['io.netty:netty-codec'], projectUris: at('lib') }),
          ),
          /property netty\.version .*io\.netty:netty-all, which is held in app/u,
        );
      });

      it('keeps a property a BOM is imported at, when the BOM manages a held one', async () => {
        central.add('x:bom:1', bomPom('bom', dependency('g', 'a', '1.0')));
        writeFileSync(
          at('pom.xml'),
          withImport(withProperty(ROOT, 'stack.version', '1'), importOf('bom', '${stack.version}')),
        );
        writeFileSync(at('app/pom.xml'), module('app', dependency('g', 'a')));
        writeFileSync(at('lib/pom.xml'), module('lib', dependency('g', 'b', '${stack.version}')));
        assertHeldBack(
          await plan({ id: 'g:a', project: 'app' }, (input, at) =>
            planUpdate(input, { ids: ['g:b'], projectUris: at('lib') }),
          ),
          /property stack\.version .*g:a, (?:which is )?held in app/u,
        );
      });

      it('keeps a property an outer BOM is imported at, when a BOM it imports manages a held one', async () => {
        central.add('x:inner:1', bomPom('inner', dependency('g', 'a', '1.0')));
        central.add('x:outer:1', bomPom('outer', importOf('inner', '1')));
        writeFileSync(
          at('pom.xml'),
          withImport(
            withProperty(ROOT, 'stack.version', '1'),
            importOf('outer', '${stack.version}'),
          ),
        );
        writeFileSync(at('app/pom.xml'), module('app', dependency('g', 'a')));
        writeFileSync(at('lib/pom.xml'), module('lib', dependency('g', 'b', '${stack.version}')));
        assertHeldBack(
          await plan({ id: 'g:a', project: 'app' }, (input, at) =>
            planUpdate(input, { ids: ['g:b'], projectUris: at('lib') }),
          ),
          /g:a, (?:which is )?held in app/u,
        );
      });

      it('keeps what a BOM that is a workspace module manages for a held one', async () => {
        mkdirSync(at('bom'));
        writeFileSync(
          at('bom/pom.xml'),
          bomPom(
            'bom',
            dependency('g', 'a', '${line.version}'),
            '  <properties>\n    <line.version>1.0</line.version>\n  </properties>\n',
          ).replace(
            '</project>',
            `  <dependencies>\n${dependency('g', 'b', '${line.version}')}  </dependencies>\n</project>`,
          ),
        );
        writeFileSync(
          at('pom.xml'),
          withImport(
            ROOT.replace('<module>app</module>', '<module>app</module>\n    <module>bom</module>'),
            importOf('bom', '1'),
          ),
        );
        writeFileSync(at('app/pom.xml'), module('app', dependency('g', 'a')));
        assertHeldBack(
          await plan({ id: 'g:a', project: 'app' }, (input, at) =>
            planUpdate(input, { ids: ['g:b'], projectUris: at('bom') }),
          ),
          /property line\.version .*g:a, which is held in app/u,
        );
      });

      it('keeps a property another property in a parent is built from', async () => {
        writeFileSync(
          at('pom.xml'),
          withProperty(ROOT, 'a', '${b}')
            .replace('<module>app</module>\n    ', '')
            .replace('<module>lib</module>', '<module>mid</module>'),
        );
        mkdirSync(at('mid'));
        writeFileSync(
          at('mid/pom.xml'),
          module('mid', '').replace(
            '<dependencies>\n  </dependencies>',
            '<packaging>pom</packaging>\n  <modules>\n    <module>app</module>\n    <module>lib</module>\n  </modules>\n  <properties>\n    <b>1.0</b>\n  </properties>',
          ),
        );
        for (const [name, written] of [
          ['app', dependency('g', 'x', '${a}')],
          ['lib', dependency('g', 'y', '${b}')],
        ] as const) {
          mkdirSync(at(`mid/${name}`));
          writeFileSync(
            at(`mid/${name}/pom.xml`),
            module(name, written).replace(
              '<artifactId>root</artifactId>',
              '<artifactId>mid</artifactId>',
            ),
          );
        }
        rmSync(at('app'), { force: true, recursive: true });
        rmSync(at('lib'), { force: true, recursive: true });
        assertHeldBack(
          await plan({ id: 'g:x', project: 'app' }, (input, at) =>
            planUpdate(input, { ids: ['g:y'], projectUris: at('lib') }),
          ),
          /property b .*g:x, which is held in app/u,
        );
      });

      it('keeps every POM a held declaration of unknown version inherits from', async () => {
        writeFileSync(at('pom.xml'), withImport(ROOT, importOf('missing-bom', '1')));
        writeFileSync(at('app/pom.xml'), module('app', dependency('g', 'a')));
        assertHeldBack(
          await plan({ id: 'g:a', project: 'app' }, (input, at) =>
            planUpdate(input, { ids: [GUAVA], projectUris: at('lib') }),
          ),
          /g:a is held in app, and what sets its version could not all be read \(The BOM x:missing-bom:1 could not be read: It is not on Maven Central\), so its version is not known for certain\./u,
        );
      });

      it('keeps every POM a held declaration of unknown version is read from, a BOM module too', async () => {
        // Not in app's lineage (app → root): root imports the workspace BOM, which sets r.version
        // and imports a remote BOM at it that is nowhere, so g:a's version is unknown before and
        // after an edit of r.version.
        mkdirSync(at('wbom'));
        writeFileSync(
          at('wbom/pom.xml'),
          bomPom(
            'wbom',
            importOf('missing-r', '${r.version}'),
            '  <properties>\n    <r.version>1</r.version>\n  </properties>\n',
          ).replace(
            '</project>',
            `  <dependencies>\n${dependency('g', 'b', '${r.version}')}  </dependencies>\n</project>`,
          ),
        );
        writeFileSync(
          at('pom.xml'),
          withImport(
            ROOT.replace('<module>app</module>', '<module>app</module>\n    <module>wbom</module>'),
            importOf('wbom', '1'),
          ),
        );
        writeFileSync(at('app/pom.xml'), module('app', dependency('g', 'a')));
        assertHeldBack(
          await plan({ id: 'g:a', project: 'app' }, (input, at) =>
            planUpdate(input, { ids: ['g:b'], projectUris: at('wbom') }),
          ),
          /^g:a is held in app, and what sets its version could not all be read \(The BOM x:missing-r:1 could not be read: [^)]*\), so its version is not known for certain\. The property r\.version .* is in a POM it is read from, so it is not made, even if it would not move it, until what is missing can be read\.$/mu,
        );
      });

      it('keeps a property a held version range is built from', async () => {
        writeFileSync(at('pom.xml'), withProperty(ROOT, 'lo.version', '1.0'));
        writeFileSync(
          at('app/pom.xml'),
          module('app', dependency('g', 'a', '[${lo.version},2.0)')),
        );
        writeFileSync(at('lib/pom.xml'), module('lib', dependency('g', 'b', '${lo.version}')));
        assertHeldBack(
          await plan({ id: 'g:a', project: 'app' }, (input, at) =>
            planUpdate(input, { ids: ['g:b'], projectUris: at('lib') }),
          ),
          /property lo\.version .*g:a, which is held in app/iu,
        );
      });

      it('keeps a property two BOMs are imported at, when the second manages a held one', async () => {
        central.add('x:first:1', bomPom('first', dependency('g', 'c', '1.0')));
        central.add('x:second:1', bomPom('second', dependency('g', 'a', '1.0')));
        writeFileSync(
          at('pom.xml'),
          withImport(
            withImport(
              withProperty(ROOT, 'stack.version', '1'),
              importOf('first', '${stack.version}'),
            ),
            importOf('second', '${stack.version}'),
          ),
        );
        writeFileSync(at('app/pom.xml'), module('app', dependency('g', 'a')));
        writeFileSync(at('lib/pom.xml'), module('lib', dependency('g', 'b', '${stack.version}')));
        assertHeldBack(
          await plan({ id: 'g:a', project: 'app' }, (input, at) =>
            planUpdate(input, { ids: ['g:b'], projectUris: at('lib') }),
          ),
          /property stack\.version .*g:a, (?:which is )?held in app/iu,
        );
      });

      it('keeps only the edits that together move a held one, and makes the rest', async () => {
        // No two edits of a real POM move a held version together without one doing so alone, so
        // the read reports app's slf4j-api as moved only when both of these edits are made.
        const together = (ports: HoldCheckPorts): HoldCheckPorts => ({
          ...ports,
          discover: async (files, only) => {
            const found = await ports.discover(files, only);
            const [rootPom, libPom] = await Promise.all(
              ['pom.xml', 'lib/pom.xml'].map((name) => files.readText(at(name), 1_000_000)),
            );
            const both =
              (rootPom ?? '').includes('33.0.0-jre') && (libPom ?? '').includes('2.0.13');

            return {
              ...found,
              packages: found.packages.map((entry) =>
                entry.id === SLF4J && both
                  ? {
                      ...entry,
                      installs: entry.installs.map((install) =>
                        install.projectName === 'app' ? { ...install, version: '9' } : install,
                      ),
                    }
                  : entry,
              ),
            };
          },
        });
        const { checked, unchecked } = await plan(
          { id: SLF4J, project: 'app' },
          (input, at) => planUpdate(input, { ids: [SLF4J, GUAVA, LANG], projectUris: at('lib') }),
          together,
        );
        const descriptions = (planned: Plan): string[] =>
          planned.steps.flatMap((step) => step.edits.map((edit) => edit.description));
        const kept = descriptions(checked);
        const dropped = descriptions(unchecked).filter((edit) => !kept.includes(edit));
        const reasons = checked.skipped.map((skip) => skip.reason).join('\n');

        assert.equal(dropped.length, 2, `dropped: ${dropped.join('; ')}`);
        assert.ok(kept.length > 0, 'the unrelated edit is still made');
        assert.match(
          reasons,
          /, made together with .*, would also change org\.slf4j:slf4j-api, which is held in app, so neither is made\./u,
        );
      });

      describe('an import that outranks the held one’s source and cannot be read', () => {
        // first:${stack.version} comes before second:1, which manages the held g:a. If first's new
        // version cannot be read, what it would manage is not known: it could move g:a.
        beforeEach(() => {
          central.add('x:first:1', bomPom('first', dependency('g', 'c', '1.0')));
          central.add('x:second:1', bomPom('second', dependency('g', 'a', '1.0')));
          writeFileSync(
            at('pom.xml'),
            withImport(
              withImport(
                withProperty(ROOT, 'stack.version', '1'),
                importOf('first', '${stack.version}'),
              ),
              importOf('second', '1'),
            ),
          );
          writeFileSync(at('app/pom.xml'), module('app', dependency('g', 'a')));
          writeFileSync(at('lib/pom.xml'), module('lib', dependency('g', 'b', '${stack.version}')));
        });
        const update = (input: PlanInput, at: (...names: string[]) => string[]): Plan =>
          planUpdate(input, { ids: ['g:b'], projectUris: at('lib') });

        it('keeps the edit when the new version is not there', async () => {
          assertHeldBack(
            await plan({ id: 'g:a', project: 'app' }, update),
            /^The property stack\.version .* would leave g:a, held in app, read with a parent or BOM that cannot be read \(The BOM x:first:2\.0\.13 could not be read: It is not on Maven Central\), so what it does to it is not known, and it is not made\.$/mu,
          );
        });

        it('keeps the edit when asking for the new version fails', async () => {
          central.fail('x:first:2.0.13', 500);
          assertHeldBack(
            await plan({ id: 'g:a', project: 'app' }, update),
            /would leave g:a, held in app, read with a parent or BOM that cannot be read \(The BOM x:first:2\.0\.13 could not be read: Maven Central answered 500\)/u,
          );
        });

        it('keeps every POM the held one is read from when offline, which keeps more than it needs', async () => {
          assertHeldBack(
            await plan({ id: 'g:a', project: 'app' }, update, (ports) =>
              checkPorts(ports.isHeld, { blocked: 'Maven is set to work offline.' }),
            ),
            /^g:a is held in app, and what sets its version could not all be read \(The BOM x:first:1 could not be read: Maven is set to work offline\), so its version is not known for certain\. The property stack\.version .* is in a POM it is read from, so it is not made, even if it would not move it, until what is missing can be read\.$/mu,
          );
        });
      });

      it('keeps every POM a held declaration of unknown version is read from, through nested workspace BOMs', async () => {
        for (const name of ['outer', 'inner']) {
          mkdirSync(at(name));
        }
        writeFileSync(at('outer/pom.xml'), bomPom('outer', importOf('inner', '1')));
        writeFileSync(
          at('inner/pom.xml'),
          bomPom(
            'inner',
            importOf('missing-q', '1'),
            '  <properties>\n    <q>1</q>\n  </properties>\n',
          ).replace(
            '</project>',
            `  <dependencies>\n${dependency('g', 'b', '${q}')}  </dependencies>\n</project>`,
          ),
        );
        writeFileSync(
          at('pom.xml'),
          withImport(
            ROOT.replace(
              '<module>app</module>',
              '<module>app</module>\n    <module>outer</module>\n    <module>inner</module>',
            ),
            importOf('outer', '1'),
          ),
        );
        writeFileSync(at('app/pom.xml'), module('app', dependency('g', 'a')));
        assertHeldBack(
          await plan({ id: 'g:a', project: 'app' }, (input, at) =>
            planUpdate(input, { ids: ['g:b'], projectUris: at('inner') }),
          ),
          /^g:a is held in app, .* The property q in inner\/pom\.xml is in a POM it is read from, so it is not made, even if it would not move it, until what is missing can be read\.$/mu,
        );
      });

      it('keeps every POM a held declaration of unknown version is read from, through a workspace BOM’s workspace parent', async () => {
        for (const name of ['wparent', 'wbom']) {
          mkdirSync(at(name));
        }
        writeFileSync(
          at('wparent/pom.xml'),
          bomPom(
            'wparent',
            importOf('missing-q', '1'),
            '  <properties>\n    <q>1</q>\n  </properties>\n',
          ).replace(
            '</project>',
            `  <dependencies>\n${dependency('g', 'b', '${q}')}  </dependencies>\n</project>`,
          ),
        );
        writeFileSync(
          at('wbom/pom.xml'),
          bomPom('wbom', dependency('g', 'a', '1.0')).replace(
            '  <groupId>x</groupId>\n  <artifactId>wbom</artifactId>',
            '  <parent>\n    <groupId>x</groupId>\n    <artifactId>wparent</artifactId>\n    <version>1</version>\n    <relativePath>../wparent/pom.xml</relativePath>\n  </parent>\n  <groupId>x</groupId>\n  <artifactId>wbom</artifactId>',
          ),
        );
        writeFileSync(
          at('pom.xml'),
          withImport(
            ROOT.replace(
              '<module>app</module>',
              '<module>app</module>\n    <module>wparent</module>\n    <module>wbom</module>',
            ),
            importOf('wbom', '1'),
          ),
        );
        writeFileSync(at('app/pom.xml'), module('app', dependency('g', 'a')));
        assertHeldBack(
          await plan({ id: 'g:a', project: 'app' }, (input, at) =>
            planUpdate(input, { ids: ['g:b'], projectUris: at('wparent') }),
          ),
          /^g:a is held in app, .* The property q in wparent\/pom\.xml is in a POM it is read from, so it is not made, even if it would not move it, until what is missing can be read\.$/mu,
        );
      });

      it('keeps every POM a held declaration of unknown version is read from, through an import in a profile alone', async () => {
        mkdirSync(at('pbom'));
        writeFileSync(
          at('pbom/pom.xml'),
          bomPom(
            'pbom',
            importOf('missing-q', '1'),
            '  <properties>\n    <q>1</q>\n  </properties>\n',
          ).replace(
            '</project>',
            `  <dependencies>\n${dependency('g', 'b', '${q}')}  </dependencies>\n</project>`,
          ),
        );
        writeFileSync(
          at('pom.xml'),
          ROOT.replace('<module>app</module>', '<module>app</module>\n    <module>pbom</module>'),
        );
        writeFileSync(
          at('app/pom.xml'),
          module('app', dependency('g', 'a', '1.0')).replace(
            '</project>',
            `  <profiles>\n    <profile>\n      <id>p</id>\n      <dependencyManagement>\n        <dependencies>\n${importOf('pbom', '1')}        </dependencies>\n      </dependencyManagement>\n    </profile>\n  </profiles>\n</project>`,
          ),
        );
        assertHeldBack(
          await plan({ id: 'g:a', project: 'app' }, (input, at) =>
            planUpdate(input, { ids: ['g:b'], projectUris: at('pbom') }),
          ),
          /^g:a is held in app, .* The property q in pbom\/pom\.xml is in a POM it is read from, so it is not made, even if it would not move it, until what is missing can be read\.$/mu,
        );
      });

      it('keeps an edit the editor refuses, which cannot be checked', async () => {
        const { checked } = await plan({ id: SLF4J, project: 'app' }, (input, at) => {
          const planned = planUpdate(input, { ids: [GUAVA], projectUris: at('lib') });
          return {
            ...planned,
            steps: planned.steps.map((step) => ({
              ...step,
              edits: step.edits.map((edit) => ({
                ...edit,
                edit: { kind: 'setProperty' as const, name: 'no.such.property', value: '1' },
              })),
            })),
          };
        });

        assert.deepEqual(checked.steps, []);
        assert.match(
          checked.skipped.map((skip) => skip.reason).join('\n'),
          /^The property guava\.version .* could not be checked against the holds \(.+\), so it is not made\.$/mu,
        );
      });

      it('keeps a POM a held declaration of unknown version is read from without reading for it', async () => {
        writeFileSync(at('pom.xml'), withImport(ROOT, importOf('missing-bom', '1')));
        writeFileSync(at('app/pom.xml'), module('app', dependency('g', 'a')));
        let reads = 0;
        const { checked } = await plan(
          { id: 'g:a', project: 'app' },
          (input, at) => planUpdate(input, { ids: [GUAVA, SLF4J], projectUris: at('lib') }),
          (ports) => ({
            ...ports,
            discover: (files, only) => {
              reads += 1;
              return ports.discover(files, only);
            },
          }),
        );

        // One read of the workspace as it is, and one of lib's edit: pom.xml's is kept unread.
        assert.equal(reads, 2);
        assert.deepEqual(
          checked.steps.map((step) => step.displayPath),
          ['lib/pom.xml'],
        );
      });

      it('finds every edit that reaches a hold before planning again, and keeps the rest', async () => {
        central.add('x:bom:1', bomPom('bom', dependency('g', 'a', '1.0')));
        central.add('x:bom2:1', bomPom('bom2', dependency('g', 'c', '1.0')));
        writeFileSync(
          at('pom.xml'),
          withImport(
            withImport(
              withProperty(withProperty(ROOT, 'stack.version', '1'), 'other.version', '1'),
              importOf('bom', '${stack.version}'),
            ),
            importOf('bom2', '${other.version}'),
          ),
        );
        writeFileSync(
          at('app/pom.xml'),
          module('app', dependency('g', 'a') + dependency('g', 'c')),
        );
        writeFileSync(
          at('lib/pom.xml'),
          module(
            'lib',
            dependency('g', 'b', '${stack.version}') +
              dependency('g', 'd', '${other.version}') +
              dependency('com.google.guava', 'guava', '${guava.version}'),
          ),
        );
        let plans = 0;
        const { checked } = await plan(
          [
            { id: 'g:a', project: 'app' },
            { id: 'g:c', project: 'app' },
          ],
          (input, at) => {
            plans += 1;
            return planUpdate(input, { ids: ['g:b', 'g:d', GUAVA], projectUris: at('lib') });
          },
        );
        const kept = checked.steps.flatMap((step) => step.edits.map((edit) => edit.description));
        const reasons = checked.skipped.map((skip) => skip.reason).join('\n');

        assert.deepEqual(kept, ['the property guava.version in pom.xml'], reasons);
        assert.match(reasons, /stack\.version .*held in app/u);
        assert.match(reasons, /other\.version .*held in app/u);
        // The first plan, the one without the holds (unchecked), and one after both are found.
        assert.equal(plans, 3);
      });

      it('checks an Update all of 300 modules with 20 holds reached through BOMs in a few seconds', async function () {
        this.timeout(60_000);
        const count = 300;
        const reachedThroughBoms = 20;
        const names = Array.from({ length: count }, (_, index) => `m${String(index)}`);
        writeFileSync(
          at('pom.xml'),
          ROOT.replace(
            '<module>lib</module>\n    <module>app</module>',
            names.map((name) => `<module>${name}</module>`).join('\n    '),
          ).replace(
            '<guava.version>',
            `${names.map((name) => `<${name}.v>1</${name}.v>`).join('\n    ')}\n    <guava.version>`,
          ),
        );
        names.forEach((name, index) => {
          const reached = index < reachedThroughBoms;
          mkdirSync(at(name));
          let text = module(
            name,
            dependency('g', `d${String(index)}`, `\${${name}.v}`) +
              dependency('g', `l${String(index)}`, '1.0') +
              (reached ? dependency('g', `a${String(index)}`) : ''),
          );

          if (reached) {
            central.add(
              `x:b${String(index)}:1`,
              bomPom(`b${String(index)}`, dependency('g', `a${String(index)}`, '1.0')),
            );
            text = text.replace(
              '  <dependencies>',
              `  <dependencyManagement>\n    <dependencies>\n${importOf(`b${String(index)}`, `\${${name}.v}`)}    </dependencies>\n  </dependencyManagement>\n  <dependencies>`,
            );
          }

          writeFileSync(at(`${name}/pom.xml`), text);
        });
        let reads = 0;
        const started = Date.now();
        const { checked } = await plan(
          names.slice(0, reachedThroughBoms).map((name, index) => ({
            id: `g:a${String(index)}`,
            project: name,
          })),
          (input, at) =>
            planUpdate(input, {
              ids: input.packages.map((entry) => entry.id),
              projectUris: at(...names),
            }),
          (ports) => ({
            ...ports,
            discover: (files, only) => {
              reads += 1;
              return ports.discover(files, only);
            },
          }),
        );
        const heldBack = checked.skipped.filter((skip) => / held in m\d+/u.test(skip.reason));

        // Each of the 20 properties a BOM is imported at is kept, alone; every other edit is made.
        assert.equal(heldBack.length, reachedThroughBoms);
        assert.equal(
          checked.steps.reduce((total, step) => total + step.edits.length, 0),
          count * 2 - reachedThroughBoms,
        );
        // Split in halves, about two reads per halving for each, rather than one per edit.
        assert.ok(reads < 250, `${String(reads)} reads`);
        assert.ok(Date.now() - started < 30_000);
      });

      describe('Cancel', () => {
        async function checkWith(
          ui: Parameters<typeof planHeldWithProgress>[0],
          onRead: (reads: number) => void = () => undefined,
        ): Promise<Plan | undefined> {
          const found = await discover();
          const state: PlanInput = {
            changes: found.changes,
            displayPath: (location) => new DiskFiles(workspace).displayPath(location),
            packages: updated(found.packages),
            projects: found.projects,
          };
          const [app] = uris(state, 'app');
          const ports = checkPorts((projectUri, id) => projectUri === app && id === SLF4J);
          let reads = 0;

          return planHeldWithProgress(
            ui,
            'Update all',
            (input) => planUpdate(input, { ids: [GUAVA], projectUris: uris(state, 'lib') }),
            state,
            {
              ...ports,
              discover: async (files, only) => {
                const read = await ports.discover(files, only);
                reads += 1;
                onRead(reads);
                return read;
              },
            },
          );
        }

        it('drops the plan when pressed during the last read', async () => {
          let cancelled = false;
          const planned = await checkWith(
            { withProgress: (_title, task) => task(() => cancelled) },
            (reads) => {
              // The workspace as it is, then the plan's edits: the second read is the last.
              cancelled = reads === 2;
            },
          );

          assert.equal(planned, undefined);
        });

        it('drops the plan when pressed as the check ends', async () => {
          let cancelled = false;
          const planned = await checkWith({
            withProgress: async (_title, task) => {
              const result = await task(() => cancelled);
              cancelled = true;
              return result;
            },
          });

          assert.equal(planned, undefined);
        });

        it('keeps the plan when not pressed', async () => {
          const planned = await checkWith({ withProgress: (_title, task) => task(() => false) });

          assert.equal(planned?.steps.length, 1);
        });
      });

      it('still changes what reaches no held declaration, and the held one never', async () => {
        const { checked } = await plan({ id: SLF4J, project: 'app' }, (input, at) =>
          planUpdate(input, { ids: [SLF4J, GUAVA, LANG], projectUris: at('app', 'lib') }),
        );

        assert.deepEqual(
          checked.steps.map((step) => step.displayPath),
          ['lib/pom.xml', 'pom.xml'],
        );
        assert.ok(
          checked.expectations.every(
            (expectation) => !(expectation.projectName === 'app' && expectation.id === SLF4J),
          ),
        );
        assert.match(
          checked.skipped.find((skip) => skip.project === 'app')?.reason ?? '',
          /^It is held/u,
        );
      });

      it('lets Install set a held declaration, which is an explicit choice', async () => {
        const { checked } = await plan({ id: SLF4J, project: 'app' }, (input, at) =>
          planInstall(
            { ...input, blocked: new Map([['anything', 'held']]) },
            { id: SLF4J, projectUris: at('app'), version: '2.0.13' },
          ),
        );

        assert.deepEqual(
          checked.steps.map((step) => step.displayPath),
          ['app/pom.xml'],
        );
      });

      it('marks as held through sharing what a change of would move a held declaration', async () => {
        writeFileSync(at('pom.xml'), withProperty(ROOT, 'netty.version', '4.1.100'));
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
        const found = await discover();
        const [app] = found.projects.filter((project) => project.name === 'app').map((p) => p.uri);
        const reach = await placesReachingHolds(
          found,
          checkPorts((projectUri, id) => projectUri === app && id === 'io.netty:netty-all'),
        );
        const placeOf = (id: string): string | undefined => {
          const install = found.packages.find((entry) => entry.id === id)?.installs[0];
          return install && found.changes.versions.get(installKey(id, install))?.key;
        };

        assert.equal(reach.has(placeOf('io.netty:netty-codec') ?? ''), true);
        assert.equal(reach.has(placeOf('org.slf4j:slf4j-api') ?? ''), false);
      });
      describe('marks', () => {
        const stackWorkspace = (): void => {
          central.add('x:bom:1', bomPom('bom', dependency('g', 'a', '1.0')));
          writeFileSync(
            at('pom.xml'),
            withImport(
              withProperty(ROOT, 'stack.version', '1'),
              importOf('bom', '${stack.version}'),
            ),
          );
          writeFileSync(at('app/pom.xml'), module('app', dependency('g', 'a')));
          writeFileSync(at('lib/pom.xml'), module('lib', dependency('g', 'b', '${stack.version}')));
        };
        const heldIn =
          (found: Discovery, project: string, id: string): HoldCheckPorts['isHeld'] =>
          (projectUri, held) =>
            held === id &&
            found.projects.some((entry) => entry.name === project && entry.uri === projectUri);
        const placeOf = (found: Discovery, id: string): string => {
          const install = found.packages.find((entry) => entry.id === id)?.installs[0];
          return (install && found.changes.versions.get(installKey(id, install))?.key) ?? '';
        };

        it('ask no repository, and count a POM not read before as reaching', async () => {
          stackWorkspace();
          const poms = centralPoms(central.client);
          const found = await discoverProjects(new DiskFiles(workspace), {
            central: poms,
            settings: {},
          });
          const before = central.requests.length;
          const reach = await placesReachingHolds(
            found,
            checkPorts(heldIn(found, 'app', 'g:a'), { central: poms, keptOnly: true }),
          );

          assert.deepEqual(central.requests.slice(before), []);
          assert.equal(reach.has(placeOf(found, 'g:b')), true);
        });

        it(`read for at most ${String(MAX_MARK_PROBES)} places`, async function () {
          this.timeout(120_000);
          const count = MAX_MARK_PROBES + 5;
          const names = Array.from({ length: count }, (_, index) => `p${String(index)}`);
          writeFileSync(
            at('pom.xml'),
            ROOT.replace(
              '<guava.version>',
              `${names.map((name) => `<${name}>1.0</${name}>`).join('\n    ')}\n    <guava.version>`,
            ),
          );
          writeFileSync(
            at('lib/pom.xml'),
            module('lib', names.map((name) => dependency('g', name, `\${${name}}`)).join('')),
          );
          const found = await discover();
          let reads = 0;

          await placesReachingHolds(found, checkPorts(heldIn(found, 'app', SLF4J)), {
            onRead: () => {
              reads += 1;
            },
          });

          // The first read is of the workspace as it is; each place after it is one more.
          assert.equal(reads, 1 + MAX_MARK_PROBES);
        });

        it('drop a released hold’s marks, and keep those another hold makes', () => {
          const marks = new Map([
            ['one', new Set([holdId('app', 'g:a')])],
            ['both', new Set([holdId('app', 'g:a'), holdId('lib', 'g:c')])],
          ]);
          const left = withoutHold(marks, { id: 'g:a', projectUris: ['app'] });

          assert.deepEqual([...left.keys()], ['both']);
          assert.deepEqual([...(left.get('both') ?? [])], [holdId('lib', 'g:c')]);
        });

        it('count the cap on remote POMs per read of the check, not across it', async () => {
          const remote = new RemotePoms(centralPoms(central.client), undefined);

          for (let index = 0; index < MAX_REMOTE_POMS; index += 1) {
            await remote.get('g', `a${String(index)}`, '1', false);
          }

          const over = await remote.get('g', 'over', '1', false);
          remote.phase();
          const next = await remote.get('g', 'next', '1', false);

          assert.match('reason' in over ? over.reason : '', /^More than 200 POMs/u);
          assert.match('reason' in next ? next.reason : '', /^It is not on Maven Central/u);
        });

        it('stop when a newer run starts', async () => {
          stackWorkspace();
          const found = await discover();
          const latest = new LatestCheck();
          const older = latest.begin();
          let reads = 0;
          const running = placesReachingHolds(found, checkPorts(heldIn(found, 'app', 'g:a')), {
            onRead: () => {
              reads += 1;

              if (reads === 1) {
                latest.begin();
              }
            },
            signal: older,
          });

          await assert.rejects(running, HoldCheckStopped);
          assert.equal(older.aborted, true);
          assert.equal(reads, 1);
        });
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
