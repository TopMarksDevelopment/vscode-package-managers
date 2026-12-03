import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { planConsolidate, planInstall, planUninstall, planUpdate } from '../extension/changePlan';
import type { Plan } from '../extension/changePlan';
import { offerDependencyMoves, reportRun, runPlan } from '../extension/changeRun';
import type { RunPorts, StepOutcome } from '../extension/changeRun';
import { ComposerLocator } from '../extension/composerExecutable';
import { createComposerRunner } from '../extension/composerRunner';
import { buildInstalledPackages } from '../extension/installedPackages';
import type { PackageLookup } from '../extension/lookups';
import { discoverProjects } from '../extension/projects';
import type { InstalledPackage, ProjectSummary } from '../shared/model';
import { filesFromDisk } from './support/files';
import { skipWithoutComposer } from './support/requireComposer';
import { composerSaid } from './support/composerSaid';
import { composerEnvironment } from './support/composerEnvironment';

const QUIET = ['--no-interaction', '--no-ansi', '--no-progress'];

/**
 * These run a real Composer against local `path` repositories, so they need no network, and skip
 * when Composer 2 is not installed. Composer's home and cache are scratch folders, so a developer's
 * own configuration is neither read nor changed. Each Composer run costs a couple of seconds, so the
 * starting project is made once and copied.
 */
describe('against a real Composer', function () {
  this.timeout(120_000);

  let executable = '';
  let root = '';
  let template = '';
  let heldTemplate = '';
  let environment: NodeJS.ProcessEnv = {};
  let copies = 0;

  const runner = (): ReturnType<typeof createComposerRunner> =>
    createComposerRunner({ environment: () => environment, workspaceFolders: () => [] });

  /**
   * `acme/one` is available as 1.0.0, 1.1.0, 1.2.0-RC1 and 2.0.0, and `acme/two` as 1.0.0 and 2.0.0,
   * from a folder beside the projects.
   */
  function writePackages(base: string): void {
    const releases: [string, string][] = [
      ...['1.0.0', '1.1.0', '1.2.0-RC1', '2.0.0'].map((version): [string, string] => [
        'one',
        version,
      ]),
      ...['1.0.0', '2.0.0'].map((version): [string, string] => ['two', version]),
    ];

    for (const [name, version] of releases) {
      mkdirSync(path.join(base, 'packages', `${name}-${version}`), { recursive: true });
      writeFileSync(
        path.join(base, 'packages', `${name}-${version}`, 'composer.json'),
        JSON.stringify({ name: `acme/${name}`, version }),
      );
    }
  }

  /**
   * `acme/one` 1.0.0 needs `acme/dep` ^1.0 and 2.0.0 needs ^2.0, so moving `one` to 2.0.0 means moving
   * `dep` too, which a command that names only `one` is not allowed to do.
   */
  function writeHeldPackages(base: string): void {
    const releases: [string, string, Record<string, string>][] = [
      ['dep', '1.0.0', {}],
      ['dep', '2.0.0', {}],
      ['one', '1.0.0', { 'acme/dep': '^1.0' }],
      ['one', '2.0.0', { 'acme/dep': '^2.0' }],
    ];

    for (const [name, version, require] of releases) {
      mkdirSync(path.join(base, 'packages', `${name}-${version}`), { recursive: true });
      writeFileSync(
        path.join(base, 'packages', `${name}-${version}`, 'composer.json'),
        JSON.stringify({ name: `acme/${name}`, require, version }),
      );
    }
  }

  function writeProject(ws: string, name: string, require: Record<string, string>): string {
    const directory = path.join(ws, name);
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      path.join(directory, 'composer.json'),
      JSON.stringify({
        name: `acme/${name}`,
        repositories: [
          { options: { symlink: false }, type: 'path', url: '../../packages/*' },
          { 'packagist.org': false },
        ],
        require,
      }),
    );
    return directory;
  }

  before(async function () {
    root = mkdtempSync(path.join(tmpdir(), 'top marks real composer '));
    environment = composerEnvironment(root);

    const status = await new ComposerLocator({
      workspaceFolders: () => [],
      configuredPath: () => undefined,
      environment: () => environment,
      probe: (found) =>
        runner()({ args: ['--version', '--no-ansi', '--no-interaction'], command: found }, root),
    }).status();

    if (!status.available) {
      skipWithoutComposer(this);
    }

    executable = status.available ? status.executable : '';

    // Locked at the lowest release, then the constraint is widened the way a person would, so the
    // lock is left behind and every kind of change has somewhere to go.
    template = path.join(root, 'template');
    writePackages(template);
    const app = writeProject(path.join(template, 'ws'), 'app', { 'acme/one': '1.0.0' });
    const result = await runner()({ args: ['update', ...QUIET], command: executable }, app);
    assert.equal(result.code, 0, composerSaid(result.output));
    writeProject(path.join(template, 'ws'), 'app', { 'acme/one': '^1.0' });

    heldTemplate = path.join(root, 'held-template');
    writeHeldPackages(heldTemplate);
    const held = writeProject(path.join(heldTemplate, 'ws'), 'app', { 'acme/one': '1.0.0' });
    const locked = await runner()({ args: ['update', ...QUIET], command: executable }, held);
    assert.equal(locked.code, 0, composerSaid(locked.output));
    writeProject(path.join(heldTemplate, 'ws'), 'app', { 'acme/one': '^1.0' });
  });

  after(() => {
    rmSync(root, { force: true, recursive: true });
  });

  /** A copy of the starting workspace, with the project folder returned beside it. */
  function copyOfTemplate(from = template): { app: string; ws: string } {
    copies += 1;
    const base = path.join(root, `copy-${copies}`);
    cpSync(from, base, { recursive: true });
    return { app: path.join(base, 'ws', 'app'), ws: path.join(base, 'ws') };
  }

  const manifestOf = (directory: string): { require?: Record<string, string> } =>
    JSON.parse(readFileSync(path.join(directory, 'composer.json'), 'utf8')) as {
      require?: Record<string, string>;
    };

  const lockedIn = (directory: string): string[] =>
    (
      JSON.parse(readFileSync(path.join(directory, 'composer.lock'), 'utf8')) as {
        packages: { name: string; version: string }[];
      }
    ).packages.map((entry) => `${entry.name}@${entry.version}`);

  const lookup = (...versions: string[]): PackageLookup => ({
    onPackagist: true,
    releases: versions.map((version) => ({ keywords: [], license: [], requirements: [], version })),
    status: 'found',
  });

  /**
   * The projects as the manager reads them now. Path packages are local to the manager, which never
   * updates them, and the scratch projects switch Packagist off to stay offline, so the packages are
   * presented as registry packages and the lookups stand in for what Packagist would say.
   */
  async function view(
    ws: string,
    lookups: Record<string, PackageLookup> = {},
    includePrerelease = false,
  ): Promise<{
    packages: InstalledPackage[];
    ports: RunPorts;
    projects: readonly ProjectSummary[];
  }> {
    const projects = (await discoverProjects(filesFromDisk(ws, true))).projects;
    const asRegistry = projects.map((found) => ({
      ...found,
      packagistDisabled: false,
      packages: found.packages.map((entry) => ({
        ...entry,
        local: false,
        ...(entry.locked ? { baseline: entry.locked } : {}),
      })),
    }));

    return {
      packages: buildInstalledPackages(
        asRegistry,
        new Map(Object.entries(lookups)),
        includePrerelease,
      ),
      ports: {
        directoryOf: (found) => path.join(ws, path.dirname(found.relativePath)),
        executable,
        log: () => undefined,
        readProjects: async () => (await discoverProjects(filesFromDisk(ws, true))).projects,
        readRepositories: async () =>
          (await discoverProjects(filesFromDisk(ws, true))).declarations,
        run: runner(),
      },
      projects: asRegistry,
    };
  }

  const all = (projects: readonly ProjectSummary[]): string[] => projects.map((found) => found.uri);
  const said = (outcomes: readonly StepOutcome[]): string[] =>
    outcomes.flatMap((outcome) => outcome.differences);

  it('writes the caret Composer is given, and locks the highest release it allows', async () => {
    const { app, ws } = copyOfTemplate();
    const { packages, ports, projects } = await view(ws);

    const plan = planInstall({
      id: 'acme/one',
      packages,
      projects,
      projectUris: all(projects),
      version: '1.0.0',
    });
    const { results: outcomes } = await runPlan(plan, ports);

    assert.equal(outcomes[0]?.failure, undefined);
    assert.equal(manifestOf(app).require?.['acme/one'], '^1.0.0');
    assert.deepEqual(lockedIn(app), ['acme/one@1.1.0']);
    assert.deepEqual(said(outcomes), [
      'Composer locked acme/one 1.1.0 in acme/app, the highest ^1.0.0 allows, not 1.0.0.',
    ]);
    assert.equal(reportRun('Installing acme/one 1.0.0', outcomes, plan.skipped).level, 'warning');
  });

  it('moves the lock alone, leaving the constraint, when the update fits it', async () => {
    const { app, ws } = copyOfTemplate();
    const { packages, ports, projects } = await view(ws, { 'acme/one': lookup('1.0.0', '1.1.0') });

    const plan = planUpdate({
      ids: ['acme/one'],
      lockOnly: true,
      packages,
      projects,
      projectUris: all(projects),
    });
    const { results: outcomes } = await runPlan(plan, ports);

    assert.deepEqual(
      plan.steps.map((step) => step.change.type),
      ['update'],
    );
    assert.equal(outcomes[0]?.failure, undefined);
    assert.equal(manifestOf(app).require?.['acme/one'], '^1.0');
    assert.deepEqual(lockedIn(app), ['acme/one@1.1.0']);
    assert.deepEqual(said(outcomes), []);
  });

  it('writes a new constraint for a new major, and only when asked to change one', async () => {
    const { app, ws } = copyOfTemplate();
    const { packages, ports, projects } = await view(ws, {
      'acme/one': lookup('1.0.0', '1.1.0', '2.0.0'),
    });
    const request = { ids: ['acme/one'], packages, projects, projectUris: all(projects) };

    assert.deepEqual(planUpdate({ ...request, lockOnly: true }).steps, []);

    const { results: outcomes } = await runPlan(planUpdate({ ...request, lockOnly: false }), ports);

    assert.equal(outcomes[0]?.failure, undefined);
    assert.equal(manifestOf(app).require?.['acme/one'], '^2.0.0');
    assert.deepEqual(lockedIn(app), ['acme/one@2.0.0']);
    assert.deepEqual(said(outcomes), []);
  });

  it('needs a new constraint for a pre-release, because composer update alone stays on the stable release', async () => {
    const { app, ws } = copyOfTemplate();

    const stayed = await runner()(
      { args: ['update', ...QUIET, 'acme/one'], command: executable },
      app,
    );
    assert.equal(stayed.code, 0, composerSaid(stayed.output));
    assert.deepEqual(lockedIn(app), ['acme/one@1.1.0']);

    const { packages, ports, projects } = await view(
      ws,
      { 'acme/one': lookup('1.0.0', '1.1.0', '1.2.0-RC1') },
      true,
    );
    const plan = planUpdate({
      ids: ['acme/one'],
      lockOnly: false,
      packages,
      projects,
      projectUris: all(projects),
    });
    const { results: outcomes } = await runPlan(plan, ports);

    assert.deepEqual(
      plan.steps.map((step) => step.change.type),
      ['require'],
    );
    assert.equal(manifestOf(app).require?.['acme/one'], '^1.2.0-RC1');
    assert.deepEqual(lockedIn(app), ['acme/one@1.2.0-RC1']);
    assert.deepEqual(said(outcomes), []);
  });

  it('removes a package from the manifest and the lock', async () => {
    const { app, ws } = copyOfTemplate();
    const { ports, projects } = await view(ws);

    const { results: outcomes } = await runPlan(
      planUninstall({ id: 'acme/one', projects, projectUris: all(projects) }),
      ports,
    );

    assert.equal(outcomes[0]?.failure, undefined);
    assert.deepEqual(manifestOf(app).require ?? {}, {});
    assert.deepEqual(lockedIn(app), []);
    assert.deepEqual(said(outcomes), []);
  });

  it('changes only the manifest of a project with no lock, and creates no lock or vendor folder', async () => {
    const { ws } = copyOfTemplate();
    const library = writeProject(ws, 'library', {});
    const { packages, ports, projects } = await view(ws);
    const only = projects.filter((found) => found.name === 'acme/library');

    const { results: outcomes } = await runPlan(
      planInstall({
        id: 'acme/one',
        packages,
        projects: only,
        projectUris: all(only),
        version: '1.0.0',
      }),
      ports,
    );

    assert.equal(outcomes[0]?.failure, undefined);
    assert.equal(manifestOf(library).require?.['acme/one'], '^1.0.0');
    assert.equal(existsSync(path.join(library, 'composer.lock')), false);
    assert.equal(existsSync(path.join(library, 'vendor')), false);
    assert.deepEqual(said(outcomes), []);

    const { results: removal } = await runPlan(
      planUninstall({
        id: 'acme/one',
        projects: (await view(ws)).projects.filter((found) => found.name === 'acme/library'),
        projectUris: all(only),
      }),
      ports,
    );

    assert.equal(removal[0]?.failure, undefined);
    assert.deepEqual(manifestOf(library).require ?? {}, {});
    assert.equal(existsSync(path.join(library, 'composer.lock')), false);
  });

  it("shows Composer's own refusal, and Composer puts the files back", async () => {
    const { app, ws } = copyOfTemplate();
    const before = readFileSync(path.join(app, 'composer.json'), 'utf8');
    const { packages, ports, projects } = await view(ws);

    const plan: Plan = planInstall({
      id: 'acme/one',
      packages,
      projects,
      projectUris: all(projects),
      version: '9.0.0',
    });
    const { results: outcomes } = await runPlan(plan, ports);
    const report = reportRun('Installing acme/one 9.0.0', outcomes, plan.skipped);

    assert.notEqual(outcomes[0]?.failure?.code, 0);
    assert.equal(report.level, 'error');
    assert.match(report.message, /Your requirements could not be resolved/u);
    assert.match(report.message, /Problem 1/u);
    assert.equal(readFileSync(path.join(app, 'composer.json'), 'utf8'), before);
  });

  it('moves a package its dependency holds back only when run again, confirmed, with its dependencies', async () => {
    const { app, ws } = copyOfTemplate(heldTemplate);
    const manifest = readFileSync(path.join(app, 'composer.json'), 'utf8');
    const { packages, ports, projects } = await view(ws, { 'acme/one': lookup('1.0.0', '2.0.0') });

    const plan = planInstall({
      id: 'acme/one',
      packages,
      projects,
      projectUris: all(projects),
      version: '2.0.0',
    });
    const { results: refused } = await runPlan(plan, ports);

    assert.equal(refused[0]?.failure?.heldByPartialUpdate, true, refused[0]?.failure?.summary);
    assert.match(reportRun('Updating acme/one', refused, []).message, /by a partial update/u);
    assert.equal(readFileSync(path.join(app, 'composer.json'), 'utf8'), manifest);
    assert.deepEqual(lockedIn(app), ['acme/dep@1.0.0', 'acme/one@1.0.0']);

    const offer = offerDependencyMoves(refused);

    assert.ok(offer);
    assert.match(offer.detail, /--update-with-dependencies acme\/one:\^2\.0\.0/u);

    const { results: retried } = await runPlan(offer.plan, ports);

    assert.equal(retried[0]?.failure, undefined, retried[0]?.failure?.summary);
    assert.equal(manifestOf(app).require?.['acme/one'], '^2.0.0');
    assert.deepEqual(lockedIn(app), ['acme/dep@2.0.0', 'acme/one@2.0.0']);
    assert.deepEqual(said(retried), []);
  });

  it('writes the wildcard it chose into the project behind it, and leaves one that already means the same', async () => {
    const { app, ws } = copyOfTemplate();
    const library = writeProject(ws, 'library', { 'acme/one': '1.1.*' });
    const tool = writeProject(ws, 'tool', { 'acme/one': '~1.1.0' });
    const { packages, ports, projects } = await view(ws);

    assert.deepEqual(packages[0]?.consolidation, { constraint: '1.1.*', kind: 'needed' });

    const plan = planConsolidate({
      ids: ['acme/one'],
      packages,
      projects,
      projectUris: all(projects),
    });
    const { results: outcomes } = await runPlan(plan, ports);

    assert.deepEqual(
      plan.steps.map((step) => step.project.name),
      ['acme/app'],
    );
    assert.equal(outcomes[0]?.failure, undefined, outcomes[0]?.failure?.summary);
    assert.equal(manifestOf(app).require?.['acme/one'], '1.1.*');
    assert.deepEqual(lockedIn(app), ['acme/one@1.1.0']);
    assert.equal(manifestOf(library).require?.['acme/one'], '1.1.*');
    assert.equal(manifestOf(tool).require?.['acme/one'], '~1.1.0');
    assert.deepEqual(said(outcomes), []);
  });

  describe('a batch of requirements in one command', () => {
    const batch = (project: ProjectSummary, names: [string, string][]): Plan => ({
      skipped: [],
      steps: [
        {
          change: {
            kind: 'runtime',
            noUpdate: false,
            requirements: names.map(([name, constraint]) => ({ constraint, name })),
            type: 'require',
          },
          expectations: names.map(([name, constraint]) => ({ constraint, name })),
          project,
        },
      ],
    });

    it('writes every constraint and locks every package with the one command', async () => {
      const { app, ws } = copyOfTemplate();
      const { ports, projects } = await view(ws);
      const [project] = projects as [ProjectSummary];

      const { results: outcomes } = await runPlan(
        batch(project, [
          ['acme/one', '^1.1'],
          ['acme/two', '^2.0'],
        ]),
        ports,
      );

      assert.equal(outcomes.length, 1);
      assert.equal(outcomes[0]?.failure, undefined, outcomes[0]?.failure?.summary);
      assert.deepEqual(manifestOf(app).require, { 'acme/one': '^1.1', 'acme/two': '^2.0' });
      assert.deepEqual(lockedIn(app), ['acme/one@1.1.0', 'acme/two@2.0.0']);
      assert.deepEqual(said(outcomes), []);
    });

    it('is refused whole, and Composer leaves the manifest and the lock as they were', async () => {
      const { app, ws } = copyOfTemplate();
      const manifest = readFileSync(path.join(app, 'composer.json'), 'utf8');
      const lock = readFileSync(path.join(app, 'composer.lock'), 'utf8');
      const { ports, projects } = await view(ws);
      const [project] = projects as [ProjectSummary];

      const { results: outcomes } = await runPlan(
        batch(project, [
          ['acme/one', '^1.1'],
          ['acme/missing', '^1.0'],
        ]),
        ports,
      );

      assert.notEqual(outcomes[0]?.failure?.code, 0);
      assert.equal(readFileSync(path.join(app, 'composer.json'), 'utf8'), manifest);
      assert.equal(readFileSync(path.join(app, 'composer.lock'), 'utf8'), lock);
    });
  });
});
