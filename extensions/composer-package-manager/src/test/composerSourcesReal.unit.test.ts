import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import { planAddSource, planPackagist, planRemoveSource } from '../extension/changePlan';
import { reportRun, runPlan } from '../extension/changeRun';
import type { RunPorts } from '../extension/changeRun';
import { ComposerLocator } from '../extension/composerExecutable';
import { RepositoryClients } from '../extension/composerRepository';
import { createComposerRunner } from '../extension/composerRunner';
import { NO_AUTH } from '../extension/credentials';
import type { PackageLookup } from '../extension/lookups';
import { checkPackages, createAsk, planLookups } from '../extension/packageChecks';
import { Packagist } from '../extension/packagist';
import { discoverProjects } from '../extension/projects';
import { composeSources } from '../extension/sources';
import { filesFromDisk } from './support/files';
import { composerRepository, serve } from './support/localRepository';
import type { LocalServer } from './support/localRepository';
import { skipWithoutComposer } from './support/requireComposer';
import { assertComposerDidNotSay, assertComposerSaid, composerSaid } from './support/composerSaid';
import { composerEnvironment } from './support/composerEnvironment';

const QUIET = ['--no-interaction', '--no-ansi', '--no-progress'];

/**
 * A real Composer adds and removes a repository the way the manager asks, and the manager reads
 * back what Composer wrote. The repository is a v2 one served on this machine, so nothing needs the
 * network, and the tests skip when Composer 2 is not installed. Composer's home and cache are
 * scratch folders, so a developer's own configuration is neither read nor changed.
 */
describe('adding and removing a repository, against a real Composer', function () {
  this.timeout(120_000);

  let executable = '';
  let root = '';
  let server!: LocalServer;
  let environment: NodeJS.ProcessEnv = {};
  let copies = 0;

  const runner = (): ReturnType<typeof createComposerRunner> =>
    createComposerRunner({ environment: () => environment, workspaceFolders: () => [] });

  before(async function () {
    root = mkdtempSync(path.join(tmpdir(), 'top marks real sources '));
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
    server = await serve(composerRepository({ packages: { 'acme/private': ['1.2.0', '1.0.0'] } }));
  });

  after(async () => {
    await server?.close();
    rmSync(root, { force: true, recursive: true });
  });

  /** A workspace with one project, `app`, whose manifest says what the test gives it. */
  function workspace(manifest: Record<string, unknown>): { app: string; ws: string } {
    copies += 1;
    const ws = path.join(root, `copy-${copies}`, 'ws');
    const app = path.join(ws, 'app');
    mkdirSync(app, { recursive: true });
    writeFileSync(path.join(app, 'composer.json'), JSON.stringify(manifest));
    return { app, ws };
  }

  const manifestOf = (app: string): Record<string, unknown> =>
    JSON.parse(readFileSync(path.join(app, 'composer.json'), 'utf8')) as Record<string, unknown>;

  /**
   * What `repositories` declares, whichever way this Composer files it. Composer 2.9 and later keep a list and
   * names the entries they add; up to 2.8 it writes a map of ids and turns a list into a map keyed by position,
   * keeping `name` inside the entry. Both come back as the same ids in the same order, with the
   * entries that switch a repository off (`{"packagist.org": false}`) apart, since where they sit
   * differs and means nothing.
   */
  function declaredIn(app: string): {
    off: string[];
    repositories: [string, Record<string, unknown>][];
  } {
    const section = manifestOf(app).repositories;
    const entries: [string | undefined, unknown][] = Array.isArray(section)
      ? section.map((entry): [undefined, unknown] => [undefined, entry])
      : Object.entries((section ?? {}) as Record<string, unknown>);
    const off: string[] = [];
    const repositories: [string, Record<string, unknown>][] = [];

    for (const [key, entry] of entries) {
      if (entry === false && key !== undefined) {
        off.push(key);
        continue;
      }

      const spec = { ...(entry as Record<string, unknown>) };
      const [only] = Object.entries(spec);

      if (Object.keys(spec).length === 1 && only?.[1] === false) {
        off.push(only[0]);
        continue;
      }

      const named = typeof spec.name === 'string' ? spec.name : undefined;
      delete spec.name;
      repositories.push([named ?? key ?? '', spec]);
    }

    return { off, repositories };
  }

  const portsFor = (ws: string): RunPorts => ({
    directoryOf: (found) => path.join(ws, path.dirname(found.relativePath)),
    executable,
    log: () => undefined,
    readProjects: async () => (await discoverProjects(filesFromDisk(ws))).projects,
    readRepositories: async () => (await discoverProjects(filesFromDisk(ws))).declarations,
    run: runner(),
  });

  /** What the manager makes of the workspace as it is on disk now. */
  async function view(ws: string) {
    const files = filesFromDisk(ws);
    const discovery = await discoverProjects(files);

    return composeSources({
      declarations: discovery.declarations,
      files,
      projects: discovery.projects,
      trusted: true,
      user: { environmentAuth: NO_AUTH, globalAuth: NO_AUTH, repositories: [], warnings: [] },
    });
  }

  type Composed = Awaited<ReturnType<typeof view>>;

  const first = (composed: Composed): { name: string; uri: string } => {
    const [project] = composed.projects;
    assert.ok(project);
    return project;
  };

  async function add(ws: string, id: string, address: string, composed?: Composed) {
    const seen = composed ?? (await view(ws));
    const plan = planAddSource({
      address,
      id,
      projects: seen.projects,
      projectUri: first(seen).uri,
      sources: seen.rows,
    });
    const { results: outcomes } = await runPlan(plan, portsFor(ws));

    return { outcomes, plan, report: reportRun(`Adding repository ${id}`, outcomes, plan.skipped) };
  }

  async function remove(ws: string, id: string) {
    const seen = await view(ws);
    const plan = planRemoveSource({
      id,
      projects: seen.projects,
      projectUri: first(seen).uri,
      sources: seen.rows,
    });
    const { results: outcomes } = await runPlan(plan, portsFor(ws));

    return {
      outcomes,
      plan,
      report: reportRun(`Removing repository ${id}`, outcomes, plan.skipped),
    };
  }

  /** The lookup the manager makes of `acme/private`, through whatever the project now declares. */
  async function lookUp(composed: Composed): Promise<PackageLookup | undefined> {
    const lookups = new Map<string, PackageLookup>();
    const packagist = new Packagist(() =>
      Promise.resolve({ json: () => Promise.resolve({}), status: 404 }),
    );
    const repositories = new RepositoryClients(createFetchHttpClient('real-sources-test/1.0'));

    await checkPackages(
      {
        ask: createAsk({
          credentials: (uri) => composed.byProject.get(uri)?.credentials,
          packagist: () => packagist,
          repositories: () => repositories,
        }),
        isCurrent: () => true,
        lookups,
        onProgress: () => undefined,
        packagist,
        projects: composed.projects,
        signal: new AbortController().signal,
      },
      planLookups(composed.projects, lookups, composed.byProject),
    );

    return lookups.get('acme/private');
  }

  const said = (outcomes: Awaited<ReturnType<typeof add>>['outcomes']): string[] =>
    outcomes.flatMap((outcome) => outcome.differences);

  it('adds a local repository that the manager reads back, finds a package through, and removes', async () => {
    const { app, ws } = workspace({ name: 'acme/app', require: { 'acme/private': '^1.0' } });
    const address = `${server.origin}/`;

    const missing = await lookUp(await view(ws));
    assert.equal(missing?.status, 'notFound');

    const added = await add(ws, 'acme-private', address);

    assert.equal(added.outcomes[0]?.failure, undefined, added.outcomes[0]?.failure?.summary);
    assert.deepEqual(said(added.outcomes), []);
    assert.equal(added.report.level, 'information');
    assert.deepEqual(declaredIn(app), {
      off: [],
      repositories: [['acme-private', { type: 'composer', url: address }]],
    });

    const seen = await view(ws);
    const row = seen.rows.find((entry) => entry.id === 'acme-private');

    assert.equal(row?.scope, 'project');
    assert.equal(row?.queried, true);
    assert.equal(row?.removeBlockedReason, undefined);

    const found = await lookUp(seen);

    assert.equal(found?.status, 'found');
    assert.deepEqual(found?.from, ['acme-private']);
    assert.equal(found?.releases[0]?.version, '1.2.0');

    const removed = await remove(ws, 'acme-private');

    assert.equal(removed.outcomes[0]?.failure, undefined, removed.outcomes[0]?.failure?.summary);
    assert.deepEqual(said(removed.outcomes), []);
    assert.equal(removed.report.level, 'information');
    // Composer 2.9 and later drop the section; up to 2.8 it is left empty.
    assert.deepEqual(declaredIn(app), { off: [], repositories: [] });
    assert.deepEqual(manifestOf(app).require, { 'acme/private': '^1.0' });
    assert.equal((await lookUp(await view(ws)))?.status, 'notFound');
  });

  it('leaves a map section’s other entries as they were read, with the new one first', async () => {
    const mine = { type: 'artifact', url: 'dist' };
    const { app, ws } = workspace({
      name: 'acme/app',
      repositories: { mine, 'packagist.org': false },
      require: {},
    });

    const before = await view(ws);
    assert.equal(first(before) && before.projects[0]?.packagistDisabled, true);

    const added = await add(ws, 'acme-private', `${server.origin}/`, before);

    assert.equal(added.outcomes[0]?.failure, undefined, added.outcomes[0]?.failure?.summary);
    assert.deepEqual(said(added.outcomes), []);
    assert.deepEqual(declaredIn(app), {
      off: ['packagist.org'],
      repositories: [
        ['acme-private', { type: 'composer', url: `${server.origin}/` }],
        ['mine', mine],
      ],
    });

    const after = await view(ws);

    assert.equal(after.projects[0]?.packagistDisabled, true, 'Packagist is still switched off');
    assert.deepEqual(
      after.rows.filter((row) => row.scope === 'project').map((row) => row.id),
      ['acme-private', 'mine'],
    );
    assert.equal(
      after.rows.find((row) => row.id === 'mine')?.removeBlockedReason,
      'Only a composer, vcs or path repository is removed here. Edit composer.json.',
    );

    const refused = await remove(ws, 'mine');

    assert.deepEqual(refused.outcomes, []);
    assert.equal(refused.report.level, 'warning');
    assert.match(
      refused.report.message,
      /^Nothing was changed\. mine in acme\/app: Only a composer/u,
    );

    const removed = await remove(ws, 'acme-private');

    assert.equal(removed.outcomes[0]?.failure, undefined, removed.outcomes[0]?.failure?.summary);
    assert.deepEqual(said(removed.outcomes), []);
    assert.deepEqual(declaredIn(app), {
      off: ['packagist.org'],
      repositories: [['mine', mine]],
    });
    assert.equal((await view(ws)).projects[0]?.packagistDisabled, true);
  });

  it('removes a repository a list names, which Composer up to 2.8 will not remove by its name', async () => {
    const other = { type: 'vcs', url: 'https://git.acme.test/acme/y.git' };
    const { app, ws } = workspace({
      name: 'acme/app',
      repositories: [{ name: 'acme-private', type: 'composer', url: `${server.origin}/` }, other],
      require: {},
    });

    const removed = await remove(ws, 'acme-private');

    assert.equal(removed.outcomes[0]?.failure, undefined, removed.outcomes[0]?.failure?.summary);
    assert.deepEqual(said(removed.outcomes), []);
    assert.equal(removed.report.level, 'information');
    assert.deepEqual(
      declaredIn(app).repositories.map(([, entry]) => entry),
      [other],
    );
  });

  it('removes a repository Composer 2.7 or 2.8 left under a number, where it keeps a list’s entries after an add', async () => {
    const other = { type: 'vcs', url: 'https://git.acme.test/acme/y.git' };
    const { app, ws } = workspace({
      name: 'acme/app',
      repositories: {
        '0': { name: 'acme-private', type: 'composer', url: `${server.origin}/` },
        '1': other,
      },
      require: {},
    });

    const seen = await view(ws);

    assert.equal(
      seen.rows.find((row) => row.id === 'acme-private')?.removeBlockedReason,
      undefined,
    );

    const removed = await remove(ws, 'acme-private');

    assert.equal(removed.outcomes[0]?.failure, undefined, removed.outcomes[0]?.failure?.summary);
    assert.deepEqual(said(removed.outcomes), []);
    assert.deepEqual(
      declaredIn(app).repositories.map(([, entry]) => entry),
      [other],
    );
  });

  it('removes the middle one of three named entries, and leaves the other two as they were', async () => {
    const entry = (name: string): Record<string, unknown> => ({
      name,
      type: 'composer',
      url: `https://${name}.acme.test/`,
    });
    const { app, ws } = workspace({
      name: 'acme/app',
      repositories: [entry('first'), entry('acme-private'), entry('last')],
      require: {},
    });

    const removed = await remove(ws, 'acme-private');

    assert.equal(removed.outcomes[0]?.failure, undefined, removed.outcomes[0]?.failure?.summary);
    assert.deepEqual(said(removed.outcomes), []);
    assert.deepEqual(
      declaredIn(app).repositories.map(([id]) => id),
      ['first', 'last'],
    );
  });

  it('does not take away the entry that switches a repository off of the same name, and then the repository too', async () => {
    // A file made to make one click do two removals: a numbered entry named like its own off switch.
    const { app, ws } = workspace({
      name: 'acme/app',
      repositories: {
        '0': { name: 'acme-private', type: 'composer', url: `${server.origin}/` },
        'acme-private': false,
      },
      require: {},
    });

    const removed = await remove(ws, 'acme-private');
    const after = declaredIn(app);
    const entryLeft = after.repositories.some(([id]) => id === 'acme-private');
    const switchLeft = after.off.includes('acme-private');

    // Either Composer removed one of the two and the click said so, or it removed neither; never both.
    assert.ok(entryLeft || switchLeft, 'one click removed the entry and the switch');

    if (entryLeft) {
      assert.notEqual(removed.report.level, 'information');
    }
  });

  it('never says a removal is done that Composer left undone, and leaves composer.json readable', async () => {
    // Composer up to 2.8 rejects its own rewrite of a list that also switches Packagist off with an
    // entry (it writes the entry under a number), and puts the file back. Later versions remove it.
    const { app, ws } = workspace({
      name: 'acme/app',
      repositories: [
        { name: 'acme-private', type: 'composer', url: `${server.origin}/` },
        { 'packagist.org': false },
      ],
      require: {},
    });

    const removed = await remove(ws, 'acme-private');
    const after = declaredIn(app);
    const gone = !after.repositories.some(([id]) => id === 'acme-private');

    if (gone) {
      assert.equal(removed.outcomes[0]?.failure, undefined, removed.outcomes[0]?.failure?.summary);
      assert.deepEqual(said(removed.outcomes), []);
      assert.equal(removed.report.level, 'information');
    } else {
      assert.ok(
        removed.outcomes[0]?.failure !== undefined || said(removed.outcomes).length > 0,
        'it was reported as done',
      );
      assert.notEqual(removed.report.level, 'information');
    }

    assert.deepEqual(after.off, ['packagist.org']);
  });

  it('adds a git repository and a local folder, reads each back, shows where it is, and removes it', async () => {
    const { app, ws } = workspace({ name: 'acme/app', require: {} });

    for (const [id, repositoryType, address, place] of [
      ['fork', 'vcs', 'git@github.com:acme/x.git', 'github.com'],
      ['https-fork', 'vcs', 'https://git.acme.test/acme/y.git', 'git.acme.test'],
      ['local', 'path', '../packages/*', '../packages/*'],
    ] as const) {
      const seen = await view(ws);
      const plan = planAddSource({
        address,
        id,
        projects: seen.projects,
        projectUri: first(seen).uri,
        repositoryType,
        sources: seen.rows,
      });
      const { results: outcomes } = await runPlan(plan, portsFor(ws));

      assert.equal(outcomes[0]?.failure, undefined, outcomes[0]?.failure?.summary);
      assert.deepEqual(said(outcomes), [], id);

      const row = (await view(ws)).rows.find((entry) => entry.id === id);

      assert.equal(row?.type, repositoryType);
      assert.equal(row?.place, place);
      assert.equal(row?.queried, false);
      assert.equal(row?.removeBlockedReason, undefined, id);
    }

    assert.deepEqual(
      declaredIn(app).repositories.map(([id, entry]) => [id, entry.type, entry.url]),
      [
        ['local', 'path', '../packages/*'],
        ['https-fork', 'vcs', 'https://git.acme.test/acme/y.git'],
        ['fork', 'vcs', 'git@github.com:acme/x.git'],
      ],
    );

    for (const id of ['fork', 'https-fork', 'local']) {
      const removed = await remove(ws, id);

      assert.equal(removed.outcomes[0]?.failure, undefined, removed.outcomes[0]?.failure?.summary);
      assert.deepEqual(said(removed.outcomes), [], id);
    }

    assert.deepEqual(declaredIn(app), { off: [], repositories: [] });
  });

  it('refuses, without running Composer, an id the project already declares and an address it will not pass on', async () => {
    const { app, ws } = workspace({
      name: 'acme/app',
      repositories: [{ name: 'acme-private', type: 'composer', url: 'https://repo.acme.test/' }],
    });
    const manifest = readFileSync(path.join(app, 'composer.json'), 'utf8');

    const again = await add(ws, 'acme-private', 'https://other.acme.test/');
    const credentialed = await add(ws, 'another', 'https://deploy:planted-secret@repo.acme.test/');

    assert.deepEqual(again.outcomes, []);
    assert.match(again.report.message, /already declares a repository with that id/u);
    assert.deepEqual(credentialed.outcomes, []);
    assert.match(credentialed.report.message, /user name or password, which belong in auth\.json/u);
    assert.equal(credentialed.report.message.includes('planted-secret'), false);
    assert.equal(readFileSync(path.join(app, 'composer.json'), 'utf8'), manifest);
  });

  it('makes composer.lock out of date when a repository is added, because Composer hashes repositories', async () => {
    const { app, ws } = workspace({
      name: 'acme/app',
      repositories: [
        { options: { symlink: false }, type: 'path', url: '../pkg' },
        { 'packagist.org': false },
      ],
      require: { 'acme/one': '^1.0' },
    });
    mkdirSync(path.join(ws, 'pkg'), { recursive: true });
    writeFileSync(
      path.join(ws, 'pkg', 'composer.json'),
      JSON.stringify({ name: 'acme/one', version: '1.0.0' }),
    );

    const locked = await runner()({ args: ['update', ...QUIET], command: executable }, app);
    assert.equal(locked.code, 0, composerSaid(locked.output));

    const validate = (): Promise<{ code: number; output: string }> =>
      runner()(
        {
          args: ['validate', '--no-check-publish', '--no-interaction', '--no-ansi'],
          command: executable,
        },
        app,
      );
    const stale = /lock file is not up to date/u;
    const hashed = (): string => JSON.stringify(manifestOf(app).repositories);
    const original = hashed();

    assertComposerDidNotSay((await validate()).output, stale);

    const added = await add(ws, 'acme-private', `${server.origin}/`);
    assert.equal(added.outcomes[0]?.failure, undefined, added.outcomes[0]?.failure?.summary);
    assertComposerSaid((await validate()).output, stale);
    assert.match(added.report.message, /composer\.lock in acme\/app is now out of date/u);

    const removed = await remove(ws, 'acme-private');
    assert.equal(removed.outcomes[0]?.failure, undefined, removed.outcomes[0]?.failure?.summary);
    // Composer hashes the section as written. 2.9 and later keep a list a list, so removing what was added
    // restores the hash; up to 2.8 Composer has turned the list into a map by then, which hashes differently, so
    // the lock stays out of date although the same repositories are declared.
    assert.equal(declaredIn(app).repositories.length, 1);
    if (hashed() === original) {
      assertComposerDidNotSay((await validate()).output, stale);
    } else {
      assertComposerSaid((await validate()).output, stale);
    }
    assert.match(removed.report.message, /composer\.lock in acme\/app is now out of date/u);
  });

  it('is brought up to date by composer update --lock, which is what the notice tells the user to run, without moving a version', async () => {
    const { app, ws } = workspace({
      name: 'acme/app',
      repositories: [
        { options: { symlink: false }, type: 'path', url: '../pkg' },
        { 'packagist.org': false },
      ],
      require: { 'acme/one': '^1.0' },
    });
    mkdirSync(path.join(ws, 'pkg'), { recursive: true });
    writeFileSync(
      path.join(ws, 'pkg', 'composer.json'),
      JSON.stringify({ name: 'acme/one', version: '1.0.0' }),
    );
    const composer = (args: string[]): Promise<{ code: number; output: string }> =>
      runner()({ args: [...args, '--no-interaction', '--no-ansi'], command: executable }, app);
    const locked = (): string => readFileSync(path.join(app, 'composer.lock'), 'utf8');

    assert.equal((await composer(['update', '--no-progress'])).code, 0);
    const versions = (text: string): string[] =>
      (JSON.parse(text) as { packages: { name: string; version: string }[] }).packages.map(
        (entry) => `${entry.name}@${entry.version}`,
      );
    const before = versions(locked());

    // A path repository, because it can be reached; the lock goes out of date as it does for any.
    assert.equal((await composer(['config', 'repositories.more', 'path', '../pkg'])).code, 0);
    assertComposerSaid(
      (await composer(['validate', '--no-check-publish'])).output,
      /lock file is not up to date/u,
    );

    const refreshed = await composer(['update', '--lock', '--no-progress']);

    assert.equal(refreshed.code, 0, composerSaid(refreshed.output));
    assertComposerDidNotSay(
      (await composer(['validate', '--no-check-publish'])).output,
      /lock file is not up to date/u,
    );
    assert.deepEqual(versions(locked()), before);
  });

  it('switches Packagist off and on in a project whatever shape its repositories take, and the manager reads it back', async () => {
    const shapes: Record<string, unknown>[] = [
      { name: 'acme/app', require: {} },
      {
        name: 'acme/app',
        repositories: [{ options: { symlink: false }, type: 'path', url: '../p' }],
      },
      { name: 'acme/app', repositories: { mine: { type: 'path', url: '../p' } } },
    ];

    for (const manifest of shapes) {
      const { app, ws } = workspace(manifest);
      const before = await view(ws);

      assert.equal(before.projects[0]?.packagistDisabled, false);

      const switchOff = planPackagist({ off: [first(before).uri], projects: before.projects });
      const { results: offOutcomes } = await runPlan(switchOff, portsFor(ws));

      assert.equal(offOutcomes[0]?.failure, undefined, offOutcomes[0]?.failure?.summary);
      assert.deepEqual(said(offOutcomes), [], JSON.stringify(manifest));
      assert.equal((await view(ws)).projects[0]?.packagistDisabled, true, JSON.stringify(manifest));

      const switchOn = planPackagist({ off: [], projects: (await view(ws)).projects });
      const { results: onOutcomes } = await runPlan(switchOn, portsFor(ws));

      assert.equal(onOutcomes[0]?.failure, undefined, onOutcomes[0]?.failure?.summary);
      assert.deepEqual(said(onOutcomes), [], JSON.stringify(manifest));
      assert.equal((await view(ws)).projects[0]?.packagistDisabled, false);
      assert.equal(
        JSON.stringify(manifestOf(app).repositories ?? null).includes('packagist'),
        false,
      );
    }
  });

  it('adds an http address to this machine that the manager can ask, and that Composer then refuses unless secure-http is off', async () => {
    const { app, ws } = workspace({
      name: 'acme/app',
      require: { 'acme/private': '^1.0' },
    });

    const added = await add(ws, 'local', `${server.origin}/`);
    assert.equal(added.outcomes[0]?.failure, undefined, added.outcomes[0]?.failure?.summary);

    assert.equal((await lookUp(await view(ws)))?.status, 'found');

    const resolved = await runner()(
      { args: ['update', '--no-install', ...QUIET], command: executable },
      app,
    );

    assert.notEqual(resolved.code, 0);
    assertComposerSaid(
      resolved.output,
      /Your configuration does not allow connections to http:\/\//u,
    );
  });
});
