import assert from 'node:assert/strict';
import path from 'node:path';

import { MAX_PROJECTS } from '../../../../src/family/extension/projectCap';
import { discoverProjects } from '../extension/projects';
import { filesFromDisk, MemoryFiles } from './support/files';

const FIXTURES = path.join(__dirname, 'fixtures');

function workspace(files: Record<string, string>, excludeVendor = false): MemoryFiles {
  return new MemoryFiles(new Map(Object.entries(files)), excludeVendor);
}

const manifest = (value: Record<string, unknown>): string => JSON.stringify(value);
const usedBy = (notes: readonly string[]): string[] =>
  notes.filter((note) => note.startsWith('Used by'));
const names = (discovery: Awaited<ReturnType<typeof discoverProjects>>): string[] =>
  discovery.projects.map((project) => project.name);

describe('discoverProjects', () => {
  describe('against projects Composer itself locked', () => {
    it('finds each project, and not the dependency manifest under vendor/', async () => {
      const discovery = await discoverProjects(filesFromDisk(FIXTURES));

      assert.deepEqual(
        discovery.projects.map((project) => [project.name, project.relativePath, project.hasLock]),
        [
          ['acme/app', 'app/composer.json', true],
          ['acme/library', 'library/composer.json', false],
        ],
      );
      assert.deepEqual(discovery.warnings, []);
    });

    it('lists require and require-dev with their locked versions, and no platform requirement', async () => {
      const [app] = (await discoverProjects(filesFromDisk(FIXTURES))).projects;

      assert.deepEqual(
        app?.packages.map((entry) => [entry.name, entry.kind, entry.constraint, entry.locked]),
        [
          ['psr/log', 'runtime', '^3.0', '3.0.2'],
          ['monolog/monolog', 'runtime', '^3.5', '3.12.1'],
          ['psr/container', 'development', '^2.0', '2.0.2'],
        ],
      );
      assert.deepEqual(
        app?.packages.map((entry) => entry.baseline),
        ['3.0.2', '3.12.1', '2.0.2'],
      );
      assert.deepEqual(app?.about, ['Platform requirements, not packages: php >=8.1, ext-json *.']);
      assert.deepEqual(app?.notes, []);
    });

    it('shows constraints, with no assumed version, for a project without a lockfile', async () => {
      const library = (await discoverProjects(filesFromDisk(FIXTURES))).projects[1];

      assert.deepEqual(
        library?.packages.map((entry) => [
          entry.name,
          entry.constraint,
          entry.locked,
          entry.baseline,
        ]),
        [
          ['psr/log', '^1.0 || ^2.0 || ^3.0', undefined, undefined],
          ['monolog/monolog', '^3.5', undefined, undefined],
        ],
      );
      assert.match(library?.notes[0] ?? '', /^No composer\.lock/u);
    });
  });

  describe('the vendor directory rule', () => {
    const app = manifest({ name: 'acme/app', require: { 'psr/log': '^3.0' } });
    const dependency = manifest({ name: 'psr/log' });

    it("skips manifests under the enclosing project's default vendor directory", async () => {
      const discovery = await discoverProjects(
        workspace({
          '/ws/app/composer.json': app,
          '/ws/app/vendor/psr/log/composer.json': dependency,
        }),
      );

      assert.deepEqual(names(discovery), ['acme/app']);
    });

    it('follows a custom config.vendor-dir, and keeps a folder merely named vendor beside it', async () => {
      const custom = manifest({ name: 'acme/custom', config: { 'vendor-dir': 'lib/deps' } });
      const discovery = await discoverProjects(
        workspace({
          '/ws/app/composer.json': custom,
          '/ws/app/lib/deps/psr/log/composer.json': dependency,
          '/ws/app/src/vendor/acme/own/composer.json': manifest({ name: 'acme/own' }),
        }),
      );

      assert.deepEqual(names(discovery), ['acme/custom', 'acme/own']);
    });

    it('is not asked to walk vendor trees, so a project inside a folder called vendor is not found', async () => {
      const discovery = await discoverProjects(
        workspace(
          {
            '/ws/vendor/acme/own/composer.json': manifest({ name: 'acme/own' }),
            '/ws/app/composer.json': app,
          },
          true,
        ),
      );

      assert.deepEqual(names(discovery), ['acme/app']);
    });

    it('ignores a vendor-dir that leaves the project or is not a plain path', async () => {
      for (const vendorDir of ['../shared', '/abs/vendor', 'C:/vendor', '{$home}/vendor']) {
        const discovery = await discoverProjects(
          workspace({
            '/ws/app/composer.json': manifest({ config: { 'vendor-dir': vendorDir } }),
            '/ws/app/vendor/x/y/composer.json': dependency,
          }),
        );

        assert.equal(discovery.projects.length, 1, vendorDir);
      }
    });
  });

  describe('names and warnings', () => {
    it('names a project by its folder when composer.json has no name', async () => {
      const discovery = await discoverProjects(
        workspace({ '/ws/site/composer.json': manifest({ require: {} }) }),
      );

      assert.equal(discovery.projects[0]?.name, 'site');
    });

    it('warns about an unreadable manifest or lockfile and carries on', async () => {
      const discovery = await discoverProjects(
        workspace({
          '/ws/a/composer.json': '{ not json',
          '/ws/b/composer.json': manifest({ name: 'acme/b', require: { 'psr/log': '^3.0' } }),
          '/ws/b/composer.lock': '[',
          '/ws/c/composer.json': '[]',
        }),
      );
      const warnings = discovery.warnings.join('\n');

      assert.deepEqual(
        discovery.projects.map((project) => [project.name, project.hasLock]),
        [['acme/b', false]],
      );
      assert.equal(discovery.warnings.length, 3);
      assert.match(warnings, /a\/composer\.json is not a valid composer\.json/u);
      assert.match(warnings, /b\/composer\.lock is not a valid lockfile/u);
      assert.match(warnings, /c\/composer\.json is not a valid composer\.json: the top level/u);
    });

    it('warns that a merge-plugin project lists only part of its requirements', async () => {
      const discovery = await discoverProjects(
        workspace({
          '/ws/a/composer.json': manifest({ extra: { 'merge-plugin': { include: ['x.json'] } } }),
        }),
      );

      assert.match(discovery.projects[0]?.notes.join(' ') ?? '', /composer-merge-plugin/u);
    });
  });

  describe('the locked version', () => {
    const lock = (packages: unknown[], extra: Record<string, unknown> = {}): string =>
      JSON.stringify({ packages, 'packages-dev': [], ...extra });
    const lockedProject = async (require: Record<string, string>, lockText: string) => {
      const discovery = await discoverProjects(
        workspace({
          '/ws/a/composer.json': manifest({ require }),
          '/ws/a/composer.lock': lockText,
        }),
      );
      return discovery.projects[0];
    };

    it('uses the lock as the only baseline, and says when it is stale', async () => {
      const found = await lockedProject(
        { 'a/fresh': '^1.0', 'a/stale': '^2.0' },
        lock([
          { name: 'a/fresh', version: 'v1.4.0' },
          { name: 'a/stale', version: '1.9.0' },
        ]),
      );

      assert.deepEqual(
        found?.packages.map((entry) => entry.baseline),
        ['v1.4.0', '1.9.0'],
      );
      assert.equal(found?.packages[0]?.note, undefined);
      assert.equal(
        found?.packages[1]?.note,
        'composer.lock is out of date: 1.9.0 does not satisfy ^2.0. Run composer update.',
      );
    });

    it('gives no baseline to branches, aliases, local packages and packages the lock lacks', async () => {
      const found = await lockedProject(
        { 'a/branch': 'dev-main', 'a/aliased': '^1.0', 'a/local': '*', 'a/missing': '^1.0' },
        lock(
          [
            { name: 'a/branch', version: 'dev-main' },
            { name: 'a/aliased', version: 'dev-main' },
            { name: 'a/local', version: '1.0.0', dist: { type: 'path', url: '../local' } },
          ],
          {
            aliases: [
              {
                alias: '1.0.0',
                alias_normalized: '1.0.0.0',
                package: 'a/aliased',
                version: 'dev-main',
              },
            ],
          },
        ),
      );

      assert.deepEqual(
        found?.packages.map((entry) => [entry.name, entry.baseline, entry.local]),
        [
          ['a/branch', undefined, false],
          ['a/aliased', undefined, false],
          ['a/local', undefined, true],
          ['a/missing', undefined, false],
        ],
      );
      assert.match(found?.packages[0]?.note ?? '', /a branch rather than a release/u);
      assert.match(found?.packages[1]?.note ?? '', /inline alias/u);
      assert.match(found?.packages[2]?.note ?? '', /local path/u);
      assert.match(found?.packages[3]?.note ?? '', /does not list this package/u);
    });

    it('does not call a lock stale when its constraint cannot be ordered', async () => {
      const found = await lockedProject(
        { 'a/odd': '^1.0@beta' },
        lock([{ name: 'a/odd', version: '3.0.0' }]),
      );

      assert.equal(found?.packages[0]?.baseline, '3.0.0');
      assert.equal(found?.packages[0]?.note, undefined);
    });
  });

  describe('repositories', () => {
    it("keeps each project's declarations in the host, and whether it switches Packagist off", async () => {
      const discovery = await discoverProjects(
        workspace({
          '/ws/a/composer.json': manifest({
            name: 'acme/a',
            repositories: [{ type: 'vcs', url: 'https://github.com/acme/x' }],
          }),
          '/ws/b/composer.json': manifest({
            name: 'acme/b',
            repositories: {
              private: { type: 'composer', url: 'https://user:secret@r.test' },
              packagist: false,
            },
          }),
          '/ws/c/composer.json': manifest({ name: 'acme/c' }),
        }),
      );

      assert.deepEqual(
        discovery.projects.map((project) => [project.name, project.packagistDisabled]),
        [
          ['acme/a', false],
          ['acme/b', true],
          ['acme/c', false],
        ],
      );
      assert.deepEqual(
        discovery.projects.map((project) => discovery.declarations.get(project.uri)?.length),
        [1, 2, 0],
      );
    });

    it('puts no address into a project, which is what the webview is sent', async () => {
      const discovery = await discoverProjects(
        workspace({
          '/ws/b/composer.json': manifest({
            name: 'acme/b',
            repositories: { private: { type: 'composer', url: 'https://user:secret@r.test' } },
          }),
        }),
      );

      assert.doesNotMatch(JSON.stringify(discovery.projects), /secret|r.test/u);
    });
  });

  describe('members of a monorepo', () => {
    it('notes the projects the root declares as path repositories, and nothing else', async () => {
      const discovery = await discoverProjects(
        workspace({
          '/ws/composer.json': manifest({
            name: 'acme/root',
            repositories: [
              { type: 'path', url: 'packages/*' },
              { type: 'path', url: './tools/one' },
            ],
          }),
          '/ws/packages/a/composer.json': manifest({ name: 'acme/a' }),
          '/ws/packages/b/composer.json': manifest({ name: 'acme/b' }),
          '/ws/tools/one/composer.json': manifest({ name: 'acme/one' }),
          '/ws/tools/two/composer.json': manifest({ name: 'acme/two' }),
        }),
      );
      const notes = Object.fromEntries(
        discovery.projects.map((project) => [project.name, usedBy(project.about)]),
      );
      const used = ['Used by acme/root as a path repository.'];

      assert.deepEqual(notes['acme/a'], used);
      assert.deepEqual(notes['acme/b'], used);
      assert.deepEqual(notes['acme/one'], used);
      assert.deepEqual(notes['acme/two'], []);
      assert.deepEqual(notes['acme/root'], []);
    });

    it('reads repositories declared as an object, and skips urls it cannot resolve', async () => {
      const discovery = await discoverProjects(
        workspace({
          '/ws/composer.json': manifest({
            name: 'acme/root',
            repositories: {
              local: { type: 'path', url: '../outside/*' },
              abs: { type: 'path', url: '/elsewhere/lib' },
              glob: { type: 'path', url: 'pkg/*/lib' },
              vcs: { type: 'vcs', url: 'packages/a' },
              'packagist.org': false,
            },
          }),
          '/ws/packages/a/composer.json': manifest({ name: 'acme/a' }),
        }),
      );

      assert.deepEqual(
        discovery.projects.map((project) => usedBy(project.about)),
        [[], []],
      );
    });
  });

  describe('what blocks a change', () => {
    it('blocks both declarations of a package named in require and in require-dev, and only those', async () => {
      const discovery = await discoverProjects(
        workspace({
          '/ws/app/composer.json': manifest({
            name: 'acme/app',
            require: { 'monolog/monolog': '^3.5', 'psr/log': '^3.0' },
            'require-dev': { 'psr/log': '^3.0', 'psr/container': '^2.0' },
          }),
        }),
      );

      assert.deepEqual(
        discovery.projects[0]?.packages.map((entry) => [
          entry.name,
          entry.kind,
          entry.changeBlockedReason !== undefined,
        ]),
        [
          ['monolog/monolog', 'runtime', false],
          ['psr/log', 'runtime', true],
          ['psr/log', 'development', true],
          ['psr/container', 'development', false],
        ],
      );
      assert.match(
        discovery.projects[0]?.packages[1]?.changeBlockedReason ?? '',
        /psr\/log is declared in both require and require-dev/u,
      );
    });

    it('does not block the same package declared in two different projects', async () => {
      const discovery = await discoverProjects(
        workspace({
          '/ws/a/composer.json': manifest({ name: 'acme/a', require: { 'psr/log': '^3.0' } }),
          '/ws/b/composer.json': manifest({ name: 'acme/b', 'require-dev': { 'psr/log': '^3.0' } }),
        }),
      );

      assert.deepEqual(
        discovery.projects.flatMap((project) =>
          project.packages.map((entry) => entry.changeBlockedReason),
        ),
        [undefined, undefined],
      );
    });

    it('says in the note of a project without a lock that a change edits composer.json only', async () => {
      const discovery = await discoverProjects(
        workspace({
          '/ws/a/composer.json': manifest({ name: 'acme/a', require: { 'psr/log': '^3.0' } }),
        }),
      );

      assert.match(discovery.projects[0]?.notes[0] ?? '', /composer\.json only.*--no-update/u);
    });
  });

  describe('in a very large workspace', () => {
    const projects = (count: number): Record<string, string> =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => {
          const id = String(index).padStart(4, '0');
          return [`/ws/p${id}/composer.json`, manifest({ name: `acme/p${id}` })];
        }),
      );

    it('reads no more than its cap of manifests, the first by path, and says so', async () => {
      const discovery = await discoverProjects(workspace(projects(MAX_PROJECTS + 1)));

      assert.equal(discovery.projects.length, MAX_PROJECTS);
      assert.equal(
        discovery.projects.at(-1)?.relativePath,
        `p${String(MAX_PROJECTS - 1).padStart(4, '0')}/composer.json`,
      );
      assert.deepEqual(discovery.warnings, [
        'The workspace has more than 1000 composer.json files; only the first 1000 are read.',
      ]);
    });

    it('says nothing about the cap when the workspace is within it', async () => {
      const discovery = await discoverProjects(workspace(projects(MAX_PROJECTS)));

      assert.equal(discovery.projects.length, MAX_PROJECTS);
      assert.deepEqual(discovery.warnings, []);
    });
  });
});
