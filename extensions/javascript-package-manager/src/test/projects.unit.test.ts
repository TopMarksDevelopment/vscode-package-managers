import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { MAX_PROJECTS } from '../../../../src/family/extension/projectCap';
import { discoverProjects } from '../extension/projects';
import type { WorkspaceFiles } from '../extension/projects';

/** An in-memory workspace with POSIX paths and `/repo` as the only workspace folder. */
function workspace(files: Record<string, string>): WorkspaceFiles {
  return {
    directoriesToRoot(location) {
      const directories: string[] = [];

      for (let current = path.posix.dirname(location); ; current = path.posix.dirname(current)) {
        directories.push(current);

        if (current === '/repo') {
          return directories;
        }
      }
    },
    displayPath: (location) => location.replace('/repo/', ''),
    exists: (location) => Promise.resolve(location in files),
    findManifests: () =>
      Promise.resolve(Object.keys(files).filter((name) => name.endsWith('/package.json'))),
    hasUnsavedChanges: () => false,
    join: (directory, name) => path.posix.join(directory, name),
    name: (location) => path.posix.basename(location),
    readEditableText: (location) => Promise.resolve(files[location]),
    readText: (location) => Promise.resolve(files[location]),
    workspaceFolders: () => ['/repo'],
    writeRefusal: () => Promise.resolve(undefined),
    writeText: (location, text) => {
      files[location] = text;
      return Promise.resolve();
    },
  };
}

const manifest = (document: object): string => JSON.stringify(document);

describe('discoverProjects', () => {
  it('lists dependencies and detects the manager from the nearest lockfile', async () => {
    const { projects, warnings } = await discoverProjects(
      workspace({
        '/repo/package.json': manifest({ name: 'root' }),
        '/repo/packages/web/package.json': manifest({
          dependencies: { react: '^18.0.0' },
          name: 'web',
        }),
        '/repo/pnpm-lock.yaml': '',
      }),
      'npm',
    );

    assert.deepEqual(warnings, []);
    assert.deepEqual(
      projects.map((project) => [project.name, project.manager, project.managerSource]),
      [
        ['root', 'pnpm', 'lockfile'],
        ['web', 'pnpm', 'lockfile'],
      ],
    );
    assert.equal(projects[1]?.relativePath, 'packages/web/package.json');
  });

  it('names the folder of the lockfile members share, and none for a project without one', async () => {
    const { projects } = await discoverProjects(
      workspace({
        '/repo/mono/package.json': manifest({ name: 'mono' }),
        '/repo/mono/package-lock.json': '{}',
        '/repo/mono/packages/a/package.json': manifest({ name: 'a' }),
        '/repo/mono/packages/b/package.json': manifest({ name: 'b' }),
        '/repo/solo/package.json': manifest({ name: 'solo' }),
      }),
      'npm',
    );

    assert.deepEqual(
      projects.map((project) => [project.name, project.lockDirectory]),
      [
        ['mono', '/repo/mono'],
        ['a', '/repo/mono'],
        ['b', '/repo/mono'],
        ['solo', undefined],
      ],
    );
  });

  it('reads no more than its cap of manifests, and says so when there are more', async () => {
    const files: Record<string, string> = {};

    for (let index = 0; index <= MAX_PROJECTS; index += 1) {
      files[`/repo/p${String(index).padStart(4, '0')}/package.json`] = manifest({});
    }

    const { projects, warnings } = await discoverProjects(workspace(files), 'npm');

    assert.equal(projects.length, MAX_PROJECTS);
    assert.equal(
      projects.at(-1)?.relativePath,
      `p${String(MAX_PROJECTS - 1).padStart(4, '0')}/package.json`,
    );
    assert.deepEqual(warnings, [
      'The workspace has more than 1000 package.json files; only the first 1000 are read.',
    ]);
  });

  it('says nothing about the cap when the workspace is within it', async () => {
    const files: Record<string, string> = {};

    for (let index = 0; index < MAX_PROJECTS; index += 1) {
      files[`/repo/p${String(index).padStart(4, '0')}/package.json`] = manifest({});
    }

    const { projects, warnings } = await discoverProjects(workspace(files), 'npm');

    assert.equal(projects.length, MAX_PROJECTS);
    assert.deepEqual(warnings, []);
  });

  it('names a project after its folder when the manifest has no name', async () => {
    const { projects } = await discoverProjects(
      workspace({ '/repo/tools/package.json': manifest({}) }),
      'npm',
    );

    assert.equal(projects[0]?.name, 'tools');
    assert.equal(projects[0]?.managerSource, 'default');
  });

  it('reads resolved versions from package-lock.json, including hoisted ones', async () => {
    const { projects } = await discoverProjects(
      workspace({
        '/repo/package-lock.json': JSON.stringify({
          packages: {
            'node_modules/axios': { version: '1.7.2' },
            'packages/api/node_modules/lodash': { version: '4.17.21' },
          },
        }),
        '/repo/packages/api/package.json': manifest({
          dependencies: { axios: '^1.6.0', lodash: '^4.0.0' },
          name: 'api',
        }),
      }),
      'npm',
    );

    assert.deepEqual(
      projects[0]?.packages.map((entry) => [entry.name, entry.resolved]),
      [
        ['axios', '1.7.2'],
        ['lodash', '4.17.21'],
      ],
    );
  });

  it('survives an unreadable lockfile and keeps the declared ranges', async () => {
    const { projects, warnings } = await discoverProjects(
      workspace({
        '/repo/package-lock.json': '{not json',
        '/repo/package.json': manifest({ dependencies: { axios: '^1.6.0' } }),
      }),
      'npm',
    );

    assert.deepEqual(warnings, []);
    assert.equal(projects[0]?.packages[0]?.resolved, undefined);
  });

  it('warns about an invalid manifest and keeps the rest', async () => {
    const { projects, warnings } = await discoverProjects(
      workspace({
        '/repo/a/package.json': '{ nope',
        '/repo/b/package.json': manifest({ name: 'b' }),
      }),
      'npm',
    );

    assert.deepEqual(
      projects.map((project) => project.name),
      ['b'],
    );
    assert.match(warnings[0] ?? '', /a\/package\.json is not a valid package\.json/u);
  });

  it('blocks writes when the manager is ambiguous', async () => {
    const { projects } = await discoverProjects(
      workspace({
        '/repo/package-lock.json': '{}',
        '/repo/package.json': manifest({}),
        '/repo/yarn.lock': '',
      }),
      'npm',
    );

    assert.match(projects[0]?.writeBlockedReason ?? '', /ambiguous/u);
  });

  describe('the version that is installed', () => {
    const FIXTURES = path.join(__dirname, 'fixtures', 'lockfiles');
    const fixture = (file: string): string => readFileSync(path.join(FIXTURES, file), 'utf8');
    const resolvedOf = (
      projects: Awaited<ReturnType<typeof discoverProjects>>['projects'],
      project: string,
    ): [string, string | undefined, string | undefined][] =>
      (projects.find((candidate) => candidate.name === project)?.packages ?? []).map((entry) => [
        entry.name,
        entry.resolved,
        entry.resolvedFrom,
      ]);

    for (const [lockName, file] of [
      ['package-lock.json', 'npm/package-lock.json'],
      ['pnpm-lock.yaml', 'pnpm/pnpm-lock.yaml'],
      ['yarn.lock', 'yarn-classic/yarn.lock'],
      ['yarn.lock', 'yarn-berry/yarn.lock'],
      ['bun.lock', 'bun/bun.lock'],
    ] as const) {
      it(`is read from ${file} for each project of a workspace`, async () => {
        const { projects, warnings } = await discoverProjects(
          workspace({
            '/repo/package.json': fixture('package.json'),
            '/repo/packages/web/package.json': fixture('web.package.json'),
            [`/repo/${lockName}`]: fixture(file),
          }),
          'npm',
        );

        assert.deepEqual(warnings, []);
        assert.deepEqual(resolvedOf(projects, 'fixture-root').sort(), [
          ['is-odd', '3.0.1', 'lockfile'],
          ['left-pad', '1.3.0', 'lockfile'],
          ['ms', '2.1.3', 'lockfile'],
          ['ms-alias', '2.1.3', 'lockfile'],
        ]);
        assert.deepEqual(resolvedOf(projects, 'web').sort(), [
          ['debug', '4.4.3', 'lockfile'],
          ['ms', '2.0.0', 'lockfile'],
        ]);
      });
    }

    it('is read from the installed copy when there is no lockfile, nearest first', async () => {
      const { projects } = await discoverProjects(
        workspace({
          '/repo/node_modules/lodash/package.json': JSON.stringify({ version: '4.17.21' }),
          '/repo/node_modules/react/package.json': JSON.stringify({ version: '18.2.0' }),
          '/repo/packages/web/node_modules/lodash/package.json': JSON.stringify({
            version: '4.17.20',
          }),
          '/repo/packages/web/package.json': manifest({
            dependencies: { lodash: '^4.0.0', react: '^18.0.0', vue: '^3.0.0' },
            name: 'web',
          }),
        }),
        'npm',
      );

      assert.deepEqual(resolvedOf(projects, 'web'), [
        ['lodash', '4.17.20', 'installed'],
        ['react', '18.2.0', 'installed'],
        ['vue', undefined, undefined],
      ]);
    });

    it('is the lockfile when both have it', async () => {
      const { projects } = await discoverProjects(
        workspace({
          '/repo/node_modules/lodash/package.json': JSON.stringify({ version: '4.17.20' }),
          '/repo/package-lock.json': JSON.stringify({
            packages: { 'node_modules/lodash': { version: '4.17.21' } },
          }),
          '/repo/package.json': manifest({ dependencies: { lodash: '^4.0.0' } }),
        }),
        'npm',
      );

      assert.deepEqual(resolvedOf(projects, 'repo'), [['lodash', '4.17.21', 'lockfile']]);
    });

    it('is not taken from a lockfile or a folder the range no longer allows', async () => {
      const { projects } = await discoverProjects(
        workspace({
          '/repo/node_modules/lodash/package.json': JSON.stringify({ version: '3.10.1' }),
          '/repo/package-lock.json': JSON.stringify({
            packages: { 'node_modules/lodash': { version: '4.17.21' } },
          }),
          '/repo/package.json': manifest({ dependencies: { lodash: '^5.0.0' } }),
        }),
        'npm',
      );

      assert.deepEqual(resolvedOf(projects, 'repo'), [['lodash', undefined, undefined]]);
    });

    it('takes a version for an alias as the lockfile gives it', async () => {
      const { projects } = await discoverProjects(
        workspace({
          '/repo/package-lock.json': JSON.stringify({
            packages: { 'node_modules/ms-alias': { version: '2.1.3' } },
          }),
          '/repo/package.json': manifest({ dependencies: { 'ms-alias': 'npm:ms@^2.1.0' } }),
        }),
        'npm',
      );

      assert.deepEqual(resolvedOf(projects, 'repo'), [['ms-alias', '2.1.3', 'lockfile']]);
    });

    it('ignores an installed copy that is not readable, and a version that is not one', async () => {
      const { projects } = await discoverProjects(
        workspace({
          '/repo/node_modules/a/package.json': '{nope',
          '/repo/node_modules/b/package.json': JSON.stringify({ version: 4 }),
          '/repo/node_modules/c/package.json': JSON.stringify({ version: 'latest' }),
          '/repo/package.json': manifest({ dependencies: { a: '^1.0.0', b: '^1.0.0', c: '*' } }),
        }),
        'npm',
      );

      assert.deepEqual(
        resolvedOf(projects, 'repo').map(([, resolved]) => resolved),
        [undefined, undefined, undefined],
      );
    });

    it('never builds a location from a dependency name that is not a package name', async () => {
      const read: string[] = [];
      const inner = workspace({
        '/repo/package.json': manifest({
          dependencies: { '../../secret': '^1.0.0', '/etc/passwd': '^1.0.0', 'a b': '^1.0.0' },
        }),
      });

      await discoverProjects(
        {
          ...inner,
          readText: (location) => {
            read.push(location);
            return inner.readText(location);
          },
        },
        'npm',
      );

      assert.deepEqual(read, ['/repo/package.json']);
    });

    it("says once that Bun's binary lockfile is not read, and reads node_modules instead", async () => {
      const { projects, warnings } = await discoverProjects(
        workspace({
          '/repo/a/package.json': manifest({ dependencies: { ms: '^2.1.3' }, name: 'a' }),
          '/repo/b/package.json': manifest({ dependencies: { ms: '^2.1.3' }, name: 'b' }),
          '/repo/bun.lockb': 'binary',
          '/repo/node_modules/ms/package.json': JSON.stringify({ version: '2.1.3' }),
        }),
        'npm',
      );

      assert.equal(warnings.length, 1);
      assert.match(warnings[0] ?? '', /bun\.lockb.*not read/u);
      assert.deepEqual(resolvedOf(projects, 'a'), [['ms', '2.1.3', 'installed']]);
    });

    it('does not read a lockfile it cannot read, and says nothing of it', async () => {
      const { projects, warnings } = await discoverProjects(
        workspace({
          '/repo/package.json': manifest({ dependencies: { ms: '^2.1.3' } }),
          '/repo/pnpm-lock.yaml': 'garbage\n\tat all',
        }),
        'npm',
      );

      assert.deepEqual(warnings, []);
      assert.equal(projects[0]?.packages[0]?.resolved, undefined);
    });

    it("does not read another manager's lockfile for a project that names its own", async () => {
      const { projects } = await discoverProjects(
        workspace({
          '/repo/package.json': manifest({
            dependencies: { ms: '^2.1.3' },
            packageManager: 'npm@10.0.0',
          }),
          '/repo/yarn.lock': fixture('yarn-classic/yarn.lock'),
        }),
        'yarn',
      );

      assert.equal(projects[0]?.manager, 'npm');
      assert.equal(projects[0]?.packages[0]?.resolved, undefined);
    });
  });
});
