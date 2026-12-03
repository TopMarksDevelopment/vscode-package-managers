import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { findOnPath, isExecutableFile } from '../../../../src/family/extension/executable';
import {
  planConsolidate,
  planCreateLock,
  planInstall,
  planUninstall,
  planUpdate,
} from '../extension/changePlan';
import type { Plan } from '../extension/changePlan';
import { reportRun, runPlan } from '../extension/changeRun';
import { buildInstalledPackages } from '../extension/installedPackages';
import type { ModuleLookup } from '../extension/installedPackages';
import { createGoRunner } from '../extension/goRunner';
import { discoverProjects } from '../extension/projects';
import { DiskFiles } from './support/files';
import { writeFolderProxy } from './support/folderProxy';
import { goVersion, ScratchGo } from './support/realGo';

/*
 * The Go manager's changes run against the real `go`, offline: a folder is the module proxy, every
 * module is generated, and the environment is the hardened one of realGo.ts. What Go leaves on disk
 * is read back by the manager's own readers. The tests skip when there is no Go on this machine.
 */

const GO = findOnPath('go', {
  workspaceFolders: [],
  environment: process.env,
  isFile: isExecutableFile,
  platform: process.platform,
  windowsExtensions: ['.exe'],
});

const PROXY_MODULES = [
  {
    path: 'example.test/alpha',
    versions: { 'v1.0.0': { go: '1.21' }, 'v1.1.0': { go: '1.21' }, 'v1.2.0': { go: '1.21' } },
  },
  {
    path: 'example.test/beta',
    versions: {
      'v0.1.0': { go: '1.21', requires: { 'example.test/alpha': 'v1.0.0' } },
      'v0.2.0': { go: '1.21', requires: { 'example.test/alpha': 'v1.2.0' } },
    },
  },
  { path: 'example.test/future', versions: { 'v1.0.0': { go: '1.99' } } },
  {
    path: 'example.test/pinned',
    versions: {
      'v1.0.0': { go: '1.21' },
      'v1.0.1-0.20230101000000-abcdef123456': { go: '1.21' },
      'v1.1.0': { go: '1.21' },
    },
  },
];

describe('the Go manager’s changes, with the real Go', function () {
  this.timeout(120_000);

  let available = false;
  let proxyRoot: string;
  let scratch: ScratchGo;

  before(async () => {
    available = GO !== undefined && (await goVersion()) !== undefined;
  });

  beforeEach(function () {
    if (!available) {
      this.skip();
    }

    proxyRoot = mkdtempSync(path.join(tmpdir(), 'go-proxy-'));
    scratch = new ScratchGo(writeFolderProxy(proxyRoot, PROXY_MODULES));
  });

  afterEach(() => {
    scratch?.dispose();

    if (proxyRoot) {
      rmSync(proxyRoot, { force: true, recursive: true });
    }
  });

  const ports = (
    // GOTOOLCHAIN=auto proves the runner, not this test, is what keeps Go from switching toolchain.
    extra: NodeJS.ProcessEnv = { GOTOOLCHAIN: 'auto' },
  ) => {
    const files = new DiskFiles(path.join(scratch.root, 'work'));

    return {
      directoryOf: (project: { uri: string }) => path.dirname(project.uri),
      executable: GO ?? '',
      log: () => undefined,
      read: () => discoverProjects(files),
      run: createGoRunner({
        environment: () => ({ ...scratch.env, ...extra }),
        workspaceFolders: () => [path.join(scratch.root, 'work')],
      }),
    };
  };
  const view = async (lookups = new Map<string, ModuleLookup>(), installedGo?: string) => {
    const { projects } = await discoverProjects(new DiskFiles(path.join(scratch.root, 'work')));

    return {
      packages: buildInstalledPackages(projects, lookups, new Map(), false, true, installedGo),
      projects,
      uri: (name: string) => projects.find((p) => p.name === name)?.uri ?? '',
    };
  };
  const text = (folder: string, name: string): string =>
    existsSync(path.join(folder, name)) ? readFileSync(path.join(folder, name), 'utf8') : '';
  const runIt = async (plan: Plan) => {
    const run = await runPlan(plan, ports());

    return { report: reportRun('Change', run.results, plan.skipped, run.notRun), run };
  };

  it('Installs a module nothing imports as // indirect, writes go.sum, and says so', async () => {
    const folder = scratch.project('work/app', {
      'go.mod': 'module example.test/app\n\ngo 1.21\n',
    });
    const world = await view();
    const { report, run } = await runIt(
      planInstall({
        id: 'example.test/alpha',
        projectUris: [world.uri('example.test/app')],
        projects: world.projects,
        version: 'v1.0.0',
      }),
    );

    assert.deepEqual(run.results[0]?.differences, []);
    assert.equal(run.results[0]?.failure, undefined);
    assert.match(text(folder, 'go.mod'), /example\.test\/alpha v1\.0\.0 \/\/ indirect/u);
    assert.match(text(folder, 'go.sum'), /example\.test\/alpha v1\.0\.0 h1:/u);
    assert.match(report.message, /\/\/ indirect/u);
    assert.equal(report.level, 'information');
  });

  it('Updates beta and reports that Go raised alpha with it', async () => {
    const folder = scratch.project('work/app', {
      'go.mod':
        'module example.test/app\n\ngo 1.21\n\nrequire (\n\texample.test/alpha v1.0.0\n\texample.test/beta v0.1.0\n)\n',
    });

    await scratch.go(folder, ['mod', 'download', 'all']);

    const lookups = new Map<string, ModuleLookup>([
      [
        'example.test/beta',
        {
          goLines: new Map(),
          retractions: [],
          status: 'found',
          versions: ['v0.2.0', 'v0.1.0'],
        },
      ],
    ]);
    const world = await view(lookups);
    const { report, run } = await runIt(
      planUpdate({
        ids: ['example.test/beta'],
        packages: world.packages,
        projectUris: [world.uri('example.test/app')],
        projects: world.projects,
      }),
    );

    assert.deepEqual(run.results[0]?.differences, []);
    assert.deepEqual(run.results[0]?.alsoChanged, ['example.test/alpha v1.0.0 → v1.2.0']);
    assert.match(text(folder, 'go.mod'), /example\.test\/beta v0\.2\.0/u);
    assert.match(
      report.message,
      /Go also changed in example\.test\/app: example\.test\/alpha v1\.0\.0 → v1\.2\.0/u,
    );
  });

  it('Moves a requirement pinned to a commit to the release after it, from its own row and not by Update all', async () => {
    const folder = scratch.project('work/app', {
      'go.mod':
        'module example.test/app\n\ngo 1.21\n\nrequire example.test/pinned v1.0.1-0.20230101000000-abcdef123456\n',
    });

    await scratch.go(folder, ['mod', 'download', 'all']);

    // The proxy's `.info` says every version was made on 2024-01-01, after the commit of 2023.
    const lookups = new Map<string, ModuleLookup>([
      [
        'example.test/pinned',
        {
          goLines: new Map(),
          retractions: [],
          status: 'found',
          times: new Map([['v1.1.0', '2024-01-01T00:00:00Z']]),
          versions: ['v1.1.0', 'v1.0.0'],
        },
      ],
    ]);
    const world = await view(lookups);
    const wanted = {
      ids: ['example.test/pinned'],
      packages: world.packages,
      projectUris: [world.uri('example.test/app')],
      projects: world.projects,
    };

    assert.equal(world.packages[0]?.installs[0]?.updateVersion, 'v1.1.0');

    const all = planUpdate({ ...wanted, leavePinned: true });

    assert.deepEqual(all.steps, []);
    assert.match(all.skipped[0]?.reason ?? '', /pinned to a commit/u);

    const { run } = await runIt(planUpdate(wanted));

    assert.deepEqual(run.results[0]?.differences, []);
    assert.equal(run.results[0]?.failure, undefined);
    assert.match(text(folder, 'go.mod'), /example\.test\/pinned v1\.1\.0/u);
    assert.doesNotMatch(text(folder, 'go.mod'), /abcdef123456/u);
  });

  it('Uninstalls with go mod edit, touching nothing else, with the network switched off', async () => {
    const folder = scratch.project('work/app', {
      'go.mod':
        'module example.test/app\n\ngo 1.21\n\nrequire (\n\texample.test/alpha v1.0.0\n\texample.test/beta v0.1.0\n)\n',
    });
    const before = text(folder, 'go.sum');
    const world = await view();
    const run = await runPlan(
      planUninstall({
        id: 'example.test/alpha',
        projectUris: [world.uri('example.test/app')],
        projects: world.projects,
      }),
      // No proxy at all: removing a requirement must not need one.
      { ...ports({ GOPROXY: 'off', GOTOOLCHAIN: 'auto' }) },
    );

    assert.deepEqual(run.results[0]?.differences, []);
    assert.equal(run.results[0]?.failure, undefined);
    assert.doesNotMatch(text(folder, 'go.mod'), /example\.test\/alpha/u);
    assert.match(text(folder, 'go.mod'), /example\.test\/beta v0\.1\.0/u);
    assert.equal(text(folder, 'go.sum'), before);
  });

  it('Creates go.sum without touching go.mod, and refuses a change in a project without one first', async () => {
    const goMod = 'module example.test/app\n\ngo 1.21\n\nrequire example.test/beta v0.1.0\n';
    const folder = scratch.project('work/app', { 'go.mod': goMod });
    const world = await view();
    const refused = planInstall({
      id: 'example.test/beta',
      projectUris: [world.uri('example.test/app')],
      projects: world.projects,
      version: 'v0.2.0',
    });

    assert.deepEqual(refused.steps, []);
    assert.match(refused.skipped[0]?.reason ?? '', /No go\.sum/u);

    const { run } = await runIt(
      planCreateLock({ projectUris: [world.uri('example.test/app')], projects: world.projects }),
    );

    assert.deepEqual(run.results[0]?.differences, []);
    assert.equal(text(folder, 'go.mod'), goMod);
    assert.match(text(folder, 'go.sum'), /example\.test\/alpha v1\.0\.0 h1:/u);
  });

  it('Creates the hashes of a go.work member as go.work.sum, once for the workspace', async () => {
    scratch.project('work/ws', { 'go.work': 'go 1.21\n\nuse (\n\t./app\n\t./lib\n)\n' });
    const app = scratch.project('work/ws/app', {
      'go.mod': 'module example.test/app\n\ngo 1.21\n\nrequire example.test/beta v0.1.0\n',
    });
    scratch.project('work/ws/lib', {
      'go.mod': 'module example.test/lib\n\ngo 1.21\n\nrequire example.test/alpha v1.0.0\n',
    });
    const world = await view();
    const { run } = await runIt(
      planCreateLock({ projectUris: world.projects.map((p) => p.uri), projects: world.projects }),
    );
    const after = await view();

    assert.equal(run.results.length, 1);
    assert.deepEqual(run.results[0]?.differences, []);
    assert.equal(existsSync(path.join(app, 'go.sum')), false);
    assert.match(text(path.dirname(app), 'go.work.sum'), /example\.test\/beta v0\.1\.0 h1:/u);
    assert.deepEqual(
      after.projects.map((project) => project.lock.kind),
      ['read', 'read'],
    );
  });

  it('is refused by Go, unchanged, when a version needs a newer Go: the runner’s GOTOOLCHAIN=local holds', async () => {
    const goMod = 'module example.test/app\n\ngo 1.21\n';
    const folder = scratch.project('work/app', { 'go.mod': goMod });
    const world = await view();
    const { report, run } = await runIt(
      planInstall({
        id: 'example.test/future',
        projectUris: [world.uri('example.test/app')],
        projects: world.projects,
        version: 'v1.0.0',
      }),
    );

    assert.equal(run.results[0]?.failure?.code, 1);
    assert.match(
      run.results[0]?.failure?.summary ?? '',
      /requires go >= 1\.99 \(running go [\d.]+; GOTOOLCHAIN=local\)/u,
    );
    // With GOTOOLCHAIN=auto, as this test's environment says, Go would have tried to switch.
    assert.doesNotMatch(run.results[0]?.failure?.summary ?? '', /switching to/u);
    assert.equal(text(folder, 'go.mod'), goMod);
    assert.equal(report.level, 'error');
  });

  it('Consolidates a module required at different versions up to the highest, never down', async () => {
    const make = (name: string, version: string) =>
      scratch.project(`work/${name}`, {
        'go.mod': `module example.test/${name}\n\ngo 1.21\n\nrequire example.test/alpha ${version}\n`,
      });
    const a = make('a', 'v1.0.0');
    const b = make('b', 'v1.2.0');
    const c = make('c', 'v1.1.0');

    for (const folder of [a, b, c]) {
      await scratch.go(folder, ['mod', 'download', 'all']);
    }

    const world = await view();
    const entry = world.packages.find((item) => item.id === 'example.test/alpha');

    assert.deepEqual(entry?.consolidation, { kind: 'needed', version: 'v1.2.0' });

    const { run } = await runIt(
      planConsolidate({
        ids: ['example.test/alpha'],
        packages: world.packages,
        projectUris: world.projects.map((project) => project.uri),
        projects: world.projects,
      }),
    );

    assert.equal(run.results.length, 2);
    assert.ok(run.results.every((outcome) => outcome.differences.length === 0));

    for (const folder of [a, b, c]) {
      assert.match(text(folder, 'go.mod'), /example\.test\/alpha v1\.2\.0/u);
    }
  });
});
