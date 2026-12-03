import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { findOnPath, isExecutableFile } from '../../../../src/family/extension/executable';
import { parseCargoVersion } from '../extension/cargoExecutable';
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
import type { CrateLookup } from '../extension/installedPackages';
import type { ProjectSummary } from '../shared/model';
import { ScratchCargo } from './support/scratchRegistry';

function realCargo(): string | undefined {
  try {
    const version = parseCargoVersion(execFileSync('cargo', ['--version'], { encoding: 'utf8' }));

    return version && version.major === 1 && version.minor >= 66 ? version.text : undefined;
  } catch {
    return undefined;
  }
}

const CARGO = realCargo();
// Where Cargo is, found as the Go tests find Go: `which` is not a command on Windows.
const CARGO_PATH =
  findOnPath('cargo', {
    workspaceFolders: [],
    environment: process.env,
    isFile: isExecutableFile,
    platform: process.platform,
    windowsExtensions: ['.exe'],
  }) ?? '';
const SERDE = ['1.0.0', '1.0.5', '1.2.0', '2.0.0'];
const releases = (versions: readonly string[]) =>
  versions.map((version) => ({ version, yanked: false }));
const serdeLookup = new Map<string, CrateLookup>([
  ['serde', { releases: releases(SERDE), status: 'found' }],
]);
const manifest = (name: string, dependencies: string): string =>
  `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n[dependencies]\n${dependencies}`;

/** Every test here runs the Cargo on this machine against a scratch registry, and skips with none. */
(CARGO ? describe : describe.skip)('changing dependencies, against a real Cargo', function () {
  // Starting Cargo is slow on a cold machine (Windows runs it past mocha's 2 s in `beforeEach`).
  this.timeout(120_000);

  let scratch: ScratchCargo;

  const execute = async (plan: Plan) => {
    const outcome = await runPlan(plan, {
      directoryOf: (project) => scratch.directoryOf(project),
      edits: { hasUnsavedChanges: () => false, workspaceFolders: [scratch.work] },
      executable: realExecutable(),
      log: () => undefined,
      readProjects: () => scratch.projects(),
      run: scratch.runner(),
    });

    return {
      ...outcome,
      report: reportRun('Change', outcome.results, plan.skipped, outcome.notRun),
    };
  };
  const realExecutable = (): string => CARGO_PATH;
  const read = (name: string): string => readFileSync(path.join(scratch.work, name), 'utf8');
  const project = async (name: string): Promise<ProjectSummary> => {
    const found = (await scratch.projects()).find((candidate) => candidate.name === name);

    assert.ok(found, name);
    return found;
  };
  const packagesOf = async (lookups = serdeLookup) =>
    buildInstalledPackages(await scratch.projects(), lookups, new Map(), false);

  beforeEach(() => {
    scratch = new ScratchCargo({ log: ['0.4.0'], serde: SERDE });
    scratch.write({
      'Cargo.toml':
        '[workspace]\nmembers = ["a", "b"]\nresolver = "2"\n[workspace.dependencies]\nserde = "1"\n',
      'a/Cargo.toml': manifest('a', 'serde.workspace = true\n'),
      'a/src/lib.rs': '',
      'b/Cargo.toml': manifest('b', 'serde.workspace = true\n'),
      'b/src/lib.rs': '',
    });
    execFileSync('cargo', ['generate-lockfile'], {
      stdio: 'pipe',
      cwd: scratch.work,
      env: {
        ...process.env,
        CARGO_HOME: path.join(scratch.root, 'home'),
        CARGO_NET_OFFLINE: 'true',
      },
    });
  });

  afterEach(() => scratch.dispose());

  it('installs a crate in a member, writing the version chosen and saying where the lock went', async () => {
    const projects = await scratch.projects();
    const a = projects.find((candidate) => candidate.name === 'a');
    const plan = planInstall({
      id: 'log',
      packages: await packagesOf(),
      projects,
      projectUris: [a?.uri ?? ''],
      version: '0.4.0',
    });
    const { report, results } = await execute(plan);

    assert.equal(results[0]?.failure, undefined);
    assert.match(read('a/Cargo.toml'), /^log = "0\.4\.0"$/mu);
    assert.equal(report.level, 'information');
    assert.deepEqual(results[0]?.differences, []);
    assert.equal(
      (await project('a')).packages.find((entry) => entry.key === 'log')?.baseline,
      '0.4.0',
    );
  });

  it('says that Cargo locked the highest version a new requirement allows, not the one chosen', async () => {
    const projects = await scratch.projects();
    const plan = planInstall({
      id: 'serde',
      kind: 'development',
      packages: [],
      projects: projects.filter((candidate) => candidate.name === 'b'),
      projectUris: projects.filter((candidate) => candidate.name === 'b').map((p) => p.uri),
      version: '1.0.0',
    });
    const { report } = await execute(plan);

    assert.match(read('b/Cargo.toml'), /\[dev-dependencies\]\nserde = "1\.0\.0"/u);
    assert.equal(report.level, 'warning');
    assert.match(
      report.message,
      /Cargo locked serde 1\.2\.0 in b, the highest 1\.0\.0 allows, not 1\.0\.0/u,
    );
  });

  it('moves the lock within the requirement once for the workspace, and every member shows it', async () => {
    execFileSync('cargo', ['update', '--package', 'serde', '--precise', '1.0.0'], {
      stdio: 'pipe',
      cwd: scratch.work,
      env: {
        ...process.env,
        CARGO_HOME: path.join(scratch.root, 'home'),
        CARGO_NET_OFFLINE: 'true',
      },
    });
    const projects = await scratch.projects();
    const plan = planUpdate({
      ids: ['serde'],
      lockOnly: true,
      packages: await packagesOf(),
      projects,
      projectUris: projects.map((candidate) => candidate.uri),
    });

    assert.equal(plan.steps.length, 1, 'a and b share one Cargo.lock');

    const { report, results } = await execute(plan);

    assert.equal(results[0]?.failure, undefined);
    assert.deepEqual(results[0]?.differences, []);
    assert.equal(report.level, 'information');
    assert.match(read('Cargo.lock'), /name = "serde"\nversion = "1\.2\.0"/u);
    assert.equal(
      (await project('a')).packages.find((entry) => entry.key === 'serde')?.baseline,
      '1.2.0',
    );
    assert.equal(
      (await project('b')).packages.find((entry) => entry.key === 'serde')?.baseline,
      '1.2.0',
    );
  });

  it('updates past a requirement in a member that declares it itself, and in [workspace.dependencies] for one that inherits', async () => {
    scratch.write({ 'b/Cargo.toml': manifest('b', 'serde = "1"\n') });
    const projects = await scratch.projects();
    const plan = planUpdate({
      ids: ['serde'],
      lockOnly: false,
      packages: await packagesOf(),
      projects,
      projectUris: projects.map((candidate) => candidate.uri),
    });

    assert.deepEqual(plan.steps.map((step) => step.change.type).sort(), ['add', 'workspace']);
    assert.deepEqual(plan.skipped, []);
    assert.deepEqual(plan.steps.find((step) => step.change.type === 'workspace')?.affects, ['a']);

    const { report, results } = await execute(plan);

    for (const result of results) {
      assert.equal(result.failure, undefined, result.failure?.summary);
      assert.deepEqual(result.differences, []);
    }

    assert.match(read('b/Cargo.toml'), /^serde = "2\.0\.0"$/mu);
    assert.match(read('a/Cargo.toml'), /^serde\.workspace = true$/mu, 'a still inherits it');
    assert.match(read('Cargo.toml'), /^serde = "2\.0\.0"$/mu, 'from the workspace entry');
    assert.equal(report.level, 'information', report.message);
    assert.equal(
      (await project('a')).packages.find((entry) => entry.key === 'serde')?.baseline,
      '2.0.0',
    );
  });

  it('edits only the version in [workspace.dependencies], keeping comments, features and layout', async () => {
    const root = [
      '[workspace]',
      'members = ["a", "b"]',
      'resolver = "2"',
      '',
      '# Shared by every member.',
      '[workspace.dependencies]',
      'serde = { version = "1", default-features = false } # why',
      'log = "0.4"',
      '',
    ].join('\n');
    scratch.write({ 'Cargo.toml': root });
    const projects = await scratch.projects();
    const plan = planInstall({
      id: 'serde',
      packages: await packagesOf(),
      projects,
      projectUris: [(await project('a')).uri],
      version: '1.2.0',
    });

    assert.deepEqual(
      plan.steps.map((step) => step.change.type),
      ['workspace'],
    );

    const { results } = await execute(plan);

    assert.equal(results[0]?.failure, undefined, results[0]?.failure?.summary);
    assert.equal(read('Cargo.toml'), root.replace('version = "1"', 'version = "1.2.0"'));
    assert.equal(
      (await project('b')).packages.find((entry) => entry.key === 'serde')?.baseline,
      '1.2.0',
      'every member that inherits it moved',
    );
  });

  it('puts Cargo.toml and Cargo.lock back when Cargo refuses the new requirement', async () => {
    const manifestBefore = read('Cargo.toml');
    const lockBefore = read('Cargo.lock');
    const projects = await scratch.projects();
    const plan = planInstall({
      id: 'serde',
      packages: await packagesOf(),
      projects,
      projectUris: [(await project('a')).uri],
      version: '9.0.0',
    });

    const { report, results } = await execute(plan);

    assert.ok(results[0]?.failure, 'Cargo refused');
    assert.match(results[0]?.failure?.summary ?? '', /put back as they were/u);
    assert.equal(report.level, 'error');
    assert.equal(read('Cargo.toml'), manifestBefore);
    assert.equal(read('Cargo.lock'), lockBefore);
  });

  it('removes an inherited dependency from one member, and Cargo drops the workspace entry with the last user', async () => {
    let projects = await scratch.projects();
    const first = await execute(
      planUninstall({
        id: 'serde',
        packages: await packagesOf(),
        projects,
        projectUris: projects.filter((candidate) => candidate.name === 'a').map((p) => p.uri),
      }),
    );

    assert.deepEqual(first.results[0]?.differences, []);
    assert.doesNotMatch(read('a/Cargo.toml'), /serde/u);
    assert.match(read('Cargo.toml'), /^serde = "1"$/mu, 'b still inherits it');

    projects = await scratch.projects();
    await execute(
      planUninstall({
        id: 'serde',
        packages: await packagesOf(),
        projects,
        projectUris: projects.filter((candidate) => candidate.name === 'b').map((p) => p.uri),
      }),
    );

    assert.doesNotMatch(read('Cargo.toml'), /^serde/mu, 'nobody inherits it any more');
  });

  it('creates the Cargo.lock a new project lacks on request, once for its workspace, and then offers changes', async () => {
    scratch.write({
      'fresh/Cargo.toml': '[workspace]\nmembers = ["x", "y"]\nresolver = "2"\n',
      'fresh/x/Cargo.toml': manifest('x', ''),
      'fresh/x/src/lib.rs': '',
      'fresh/y/Cargo.toml': manifest('y', ''),
      'fresh/y/src/lib.rs': '',
    });
    const before = await scratch.projects();
    const bare = before.filter((candidate) => ['x', 'y'].includes(candidate.name));

    assert.ok(bare.every((candidate) => candidate.canCreateLock));
    assert.equal(
      planInstall({
        id: 'log',
        packages: [],
        projects: before,
        projectUris: bare.map((p) => p.uri),
        version: '0.4.0',
      }).steps.length,
      0,
      'refused until the lock exists',
    );

    const plan = planCreateLock({ projects: before, projectUris: bare.map((p) => p.uri) });

    assert.equal(plan.steps.length, 1, 'x and y share one lock');

    const { report, results } = await execute(plan);

    assert.equal(results[0]?.failure, undefined, results[0]?.failure?.summary);
    assert.deepEqual(results[0]?.differences, []);
    assert.equal(report.level, 'information');
    assert.ok(existsSync(path.join(scratch.work, 'fresh', 'Cargo.lock')));

    const after = await scratch.projects();

    assert.ok(
      after
        .filter((candidate) => ['x', 'y'].includes(candidate.name))
        .every((p) => p.lock.kind === 'read' && !p.canCreateLock),
    );
    assert.equal(
      planInstall({
        id: 'log',
        packages: [],
        projects: after,
        projectUris: after.filter((p) => p.name === 'x').map((p) => p.uri),
        version: '0.4.0',
      }).steps.length,
      1,
    );
    assert.deepEqual(
      planCreateLock({ projects: after, projectUris: after.map((p) => p.uri) }).steps,
      [],
      'a lock that exists is never regenerated',
    );
  });

  it('aligns the requirements a workspace declares differently, the inherited one in [workspace.dependencies]', async () => {
    const real = new ScratchCargo({ rand: ['0.7.0', '0.8.0', '0.8.5', '0.9.0', '0.9.2'] });

    try {
      real.write({
        'Cargo.toml':
          '[workspace]\nmembers = ["p", "q", "r"]\nresolver = "2"\n[workspace.dependencies]\nrand = "0.8"\n',
        'p/Cargo.toml': manifest('p', 'rand = "0.8.0"\n'),
        'p/src/lib.rs': '',
        'q/Cargo.toml': manifest('q', 'rand = "0.9"\n'),
        'q/src/lib.rs': '',
        'r/Cargo.toml': manifest('r', 'rand.workspace = true\n'),
        'r/src/lib.rs': '',
      });
      execFileSync('cargo', ['generate-lockfile'], {
        cwd: real.work,
        env: {
          ...process.env,
          CARGO_HOME: path.join(real.root, 'home'),
          CARGO_NET_OFFLINE: 'true',
        },
        stdio: 'pipe',
      });

      const projects = await real.projects();
      const packages = buildInstalledPackages(projects, new Map(), new Map(), false);
      const rand = packages.find((entry) => entry.id === 'rand');

      assert.deepEqual(rand?.consolidation, { kind: 'needed', requirement: '0.9' });

      const plan = planConsolidate({
        ids: ['rand'],
        packages,
        projects,
        projectUris: projects.map((candidate) => candidate.uri),
      });

      assert.deepEqual(plan.steps.map((step) => step.change.type).sort(), ['require', 'workspace']);
      assert.deepEqual(plan.skipped, []);

      const outcome = await runPlan(plan, {
        directoryOf: (project) => real.directoryOf(project),
        edits: { hasUnsavedChanges: () => false, workspaceFolders: [real.work] },
        executable: CARGO_PATH,
        log: () => undefined,
        readProjects: () => real.projects(),
        run: real.runner(),
      });
      const report = reportRun('Consolidating rand', outcome.results, plan.skipped);

      for (const result of outcome.results) {
        assert.equal(result.failure, undefined, result.failure?.summary);
        assert.deepEqual(result.differences, []);
      }

      assert.equal(report.level, 'information', report.message);
      assert.match(readFileSync(path.join(real.work, 'p/Cargo.toml'), 'utf8'), /^rand = "0\.9"$/mu);
      assert.match(
        readFileSync(path.join(real.work, 'r/Cargo.toml'), 'utf8'),
        /^rand\.workspace = true$/mu,
        'r still inherits, from the moved workspace entry',
      );
      assert.match(readFileSync(path.join(real.work, 'Cargo.toml'), 'utf8'), /^rand = "0\.9"$/mu);

      const after = await real.projects();
      const p = after.find((candidate) => candidate.name === 'p');

      assert.equal(p?.packages.find((entry) => entry.key === 'rand')?.baseline, '0.9.2');
    } finally {
      real.dispose();
    }
  });

  const relock = (): void => {
    execFileSync(CARGO_PATH, ['generate-lockfile'], {
      cwd: scratch.work,
      env: {
        ...process.env,
        CARGO_HOME: path.join(scratch.root, 'home'),
        CARGO_NET_OFFLINE: 'true',
      },
      stdio: 'pipe',
    });
  };

  it('updates and removes a renamed dev-dependency under a target table, changing only its line', async () => {
    const before = [
      '[package]',
      'name = "b"',
      'version = "0.1.0"',
      'edition = "2021"',
      '',
      '[target.\'cfg(target_os = "linux")\'.dev-dependencies]',
      'ser = { package = "serde", version = "1" } # keep',
      '',
    ].join('\n');
    scratch.write({ 'b/Cargo.toml': before });
    relock();
    const b = await project('b');
    const update = planUpdate({
      ids: ['serde'],
      lockOnly: false,
      packages: await packagesOf(),
      projects: await scratch.projects(),
      projectUris: [b.uri],
    });

    assert.deepEqual(update.skipped, []);
    assert.deepEqual(update.steps[0]?.change, {
      kind: 'development',
      name: 'serde',
      rename: 'ser',
      target: 'cfg(target_os = "linux")',
      type: 'add',
      version: '2.0.0',
    });

    const updated = await execute(update);

    assert.equal(updated.results[0]?.failure, undefined, updated.results[0]?.failure?.summary);
    assert.deepEqual(updated.results[0]?.differences, []);
    assert.equal(read('b/Cargo.toml'), before.replace('version = "1"', 'version = "2.0.0"'));

    const removal = planUninstall({
      id: 'serde',
      packages: await packagesOf(),
      projects: await scratch.projects(),
      projectUris: [b.uri],
    });
    const removed = await execute(removal);

    assert.equal(removed.results[0]?.failure, undefined, removed.results[0]?.failure?.summary);
    assert.deepEqual(removed.results[0]?.differences, []);
    assert.doesNotMatch(read('b/Cargo.toml'), /ser =/u);
  });

  it('changes an optional dependency a feature names as dep:, and refuses one no feature names', async () => {
    const named = [
      '[package]',
      'name = "b"',
      'version = "0.1.0"',
      'edition = "2021"',
      '',
      '[features]',
      'fast = ["dep:serde"]',
      '',
      '[dependencies]',
      'serde = { version = "1", optional = true }',
      '',
    ].join('\n');
    scratch.write({ 'b/Cargo.toml': named });
    relock();
    const b = await project('b');
    const plan = planUpdate({
      ids: ['serde'],
      lockOnly: false,
      packages: await packagesOf(),
      projects: await scratch.projects(),
      projectUris: [b.uri],
    });
    const { results } = await execute(plan);

    assert.equal(results[0]?.failure, undefined, results[0]?.failure?.summary);
    assert.equal(read('b/Cargo.toml'), named.replace('version = "1"', 'version = "2.0.0"'));

    scratch.write({
      'b/Cargo.toml': named.replace('fast = ["dep:serde"]', 'fast = []'),
    });
    relock();
    const refused = planUpdate({
      ids: ['serde'],
      lockOnly: false,
      packages: await packagesOf(),
      projects: await scratch.projects(),
      projectUris: [b.uri],
    });

    assert.deepEqual(refused.steps, []);
    assert.match(refused.skipped[0]?.reason ?? '', /no feature names as "dep:serde"/u);
  });

  it('refuses a project with no Cargo.lock without running Cargo or creating one', async () => {
    scratch.write({ 'lib/Cargo.toml': manifest('lib', ''), 'lib/src/lib.rs': '' });
    const projects = await scratch.projects();
    const lib = projects.find((candidate) => candidate.name === 'lib');
    const plan = planInstall({
      id: 'log',
      packages: [],
      projects,
      projectUris: [lib?.uri ?? ''],
      version: '0.4.0',
    });

    // `lib` is not a member of the workspace above, so it has its own (missing) lock.
    assert.deepEqual(plan.steps, []);
    assert.match(plan.skipped[0]?.reason ?? '', /No Cargo\.lock/u);
    assert.equal(existsSync(path.join(scratch.work, 'lib', 'Cargo.lock')), false);
  });

  it('reports a crate the registry does not have in Cargo’s words and leaves the manifest as it was', async () => {
    const projects = await scratch.projects();
    const before = read('a/Cargo.toml');
    const { report, results } = await execute(
      planInstall({
        id: 'no-such-crate',
        packages: [],
        projects,
        projectUris: projects.filter((candidate) => candidate.name === 'a').map((p) => p.uri),
        version: '1.0.0',
      }),
    );

    assert.ok(results[0]?.failure);
    assert.equal(report.level, 'error');
    assert.match(report.message, /no-such-crate/u);
    assert.equal(read('a/Cargo.toml'), before);
  });
});
