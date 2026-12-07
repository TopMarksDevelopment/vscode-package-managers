import assert from 'node:assert/strict';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CommandRunner } from '../../../../src/family/extension/commandRunner';
import { leakPattern } from '../../../../src/family/test/support/secrets';
import { checkExpectations, reportRun, runPlan, summarizeFailure } from '../extension/changeRun';
import type { Plan, PlannedStep } from '../extension/changePlan';
import type { DependencyReference, ProjectSummary } from '../shared/model';

const dependency = (extra: Partial<DependencyReference>): DependencyReference => ({
  inherited: false,
  key: 'serde',
  kind: 'runtime',
  name: 'serde',
  optional: false,
  requirement: '1',
  source: 'registry',
  ...extra,
});

const project = (...packages: DependencyReference[]): ProjectSummary => ({
  lock: { kind: 'read', relativePath: 'Cargo.lock', version: 4 },
  name: 'app',
  notes: [],
  packages,
  relativePath: 'app/Cargo.toml',
  uri: 'file:///work/app/Cargo.toml',
});

const BEFORE = project(dependency({ baseline: '1.0.95' }));

const addStep = (version = '1.0.200'): PlannedStep => ({
  change: { kind: 'runtime', name: 'serde', type: 'add', version },
  expectations: [
    {
      before: '1.0.95',
      key: 'serde',
      kind: 'runtime',
      name: 'serde',
      projectName: 'app',
      projectUri: BEFORE.uri,
      requirement: version,
      requirementBefore: '1',
      version,
    },
  ],
  project: BEFORE,
});

describe('checkExpectations', () => {
  it('has nothing to say when the manifest and the lock are what the step aimed at', () => {
    const after = project(dependency({ baseline: '1.0.200', requirement: '1.0.200' }));

    assert.deepEqual(checkExpectations(addStep(), [after]), []);
  });

  it('says what Cargo wrote when it is not the requirement chosen', () => {
    const after = project(dependency({ baseline: '1.0.200', requirement: '^1.0.200' }));

    assert.match(
      checkExpectations(addStep(), [after])[0] ?? '',
      /Cargo wrote \^1\.0\.200 for serde in app, not 1\.0\.200\./u,
    );
  });

  it('says when the lock holds the highest version the requirement allows, not the one chosen', () => {
    const after = project(dependency({ baseline: '1.0.229', requirement: '1.0.200' }));

    assert.match(
      checkExpectations(addStep(), [after]).join(' '),
      /locked serde 1\.0\.229 in app, the highest 1\.0\.200 allows, not 1\.0\.200/u,
    );
  });

  it('says when the lock did not move, or cannot be read for the version', () => {
    const stayed = project(dependency({ baseline: '1.0.95', requirement: '1.0.200' }));
    const unsure = project(dependency({ requirement: '1.0.200' }));

    assert.match(checkExpectations(addStep(), [stayed]).join(' '), /not 1\.0\.200.*stayed/su);
    assert.match(checkExpectations(addStep(), [unsure]).join(' '), /does not say which version/u);
  });

  it('notices a dependency that is gone, one that is still there, and a project that vanished', () => {
    const removal: PlannedStep = {
      change: { key: 'serde', kind: 'runtime', type: 'remove' },
      expectations: [
        {
          key: 'serde',
          kind: 'runtime',
          name: 'serde',
          projectName: 'app',
          projectUri: BEFORE.uri,
          removed: true,
        },
      ],
      project: BEFORE,
    };

    assert.deepEqual(checkExpectations(removal, [project()]), []);
    assert.match(checkExpectations(removal, [BEFORE])[0] ?? '', /serde is still declared in app/u);
    assert.match(checkExpectations(addStep(), [])[0] ?? '', /could not be read again/u);
    assert.match(
      checkExpectations(addStep(), [project()])[0] ?? '',
      /serde is not declared in app after the change/u,
    );
  });

  it('only looks at the section and key the step was about', () => {
    const removal: PlannedStep = {
      change: { key: 'serde', kind: 'runtime', type: 'remove' },
      expectations: [
        {
          key: 'serde',
          kind: 'runtime',
          name: 'serde',
          projectName: 'app',
          projectUri: BEFORE.uri,
          removed: true,
        },
      ],
      project: BEFORE,
    };
    const stillInDev = project(
      dependency({ kind: 'development' }),
      dependency({ target: 'cfg(unix)' }),
    );

    assert.deepEqual(checkExpectations(removal, [stillInDev]), []);
  });
});

describe('creating a lock file', () => {
  const bare = (name = 'app'): ProjectSummary => ({ ...project(), lock: { kind: 'none' }, name });
  const step = (projects: ProjectSummary[]): PlannedStep => ({
    change: { type: 'lockfile' },
    created: projects.map((entry) => ({ projectName: entry.name, projectUri: entry.uri })),
    expectations: [],
    project: projects[0] ?? bare(),
  });

  it('is judged by every project reading the lock afterwards', () => {
    const before = bare();

    assert.deepEqual(checkExpectations(step([before]), [project()]), []);
    assert.match(
      checkExpectations(step([before]), [before])[0] ?? '',
      /Cargo\.lock was not created for app/u,
    );
  });

  it('runs `cargo generate-lockfile` and reads the result back', async () => {
    const calls: (readonly string[])[] = [];
    const run: CommandRunner = (invocation) => {
      calls.push(invocation.args);
      return Promise.resolve({ code: 0, output: '    Locking 3 packages' });
    };
    let reads = 0;
    const { results } = await runPlan(
      { skipped: [], steps: [step([bare()])] },
      {
        directoryOf: () => '/work/app',
        executable: '/usr/bin/cargo',
        log: () => undefined,
        // Before the command there is no lock; after it there is.
        readProjects: () => Promise.resolve(++reads === 1 ? [bare()] : [project()]),
        run,
      },
    );

    assert.deepEqual(calls, [['generate-lockfile']]);
    assert.deepEqual(results[0]?.differences, []);
  });

  it('does not run when a lock has appeared since the plan was made', async () => {
    let ran = false;
    const run: CommandRunner = () => {
      ran = true;
      return Promise.resolve({ code: 0, output: '' });
    };
    const { results } = await runPlan(
      { skipped: [], steps: [step([bare()])] },
      {
        directoryOf: () => '/work/app',
        executable: '/usr/bin/cargo',
        log: () => undefined,
        readProjects: () => Promise.resolve([project()]),
        run,
      },
    );

    assert.equal(ran, false);
    assert.match(results[0]?.failure?.summary ?? '', /has a Cargo\.lock now.*not regenerated/su);
  });
});

describe('runPlan', () => {
  const ports = (run: CommandRunner, after: readonly ProjectSummary[], log: string[] = []) => ({
    directoryOf: () => '/work/app',
    executable: '/usr/bin/cargo',
    log: (text: string) => log.push(text),
    readProjects: () => Promise.resolve(after),
    run,
  });

  it('runs each step in the project’s folder with the command built from it, then reads the result', async () => {
    const calls: { args: readonly string[]; cwd: string }[] = [];
    const log: string[] = [];
    const run: CommandRunner = (invocation, cwd) => {
      calls.push({ args: invocation.args, cwd });
      return Promise.resolve({ code: 0, output: '    Adding serde v1.0.200 to dependencies' });
    };
    const after = project(dependency({ baseline: '1.0.200', requirement: '1.0.200' }));
    const plan: Plan = { skipped: [], steps: [addStep()] };
    const { notRun, results } = await runPlan(plan, ports(run, [after], log));

    assert.deepEqual(calls, [{ args: ['add', '--', 'serde@1.0.200'], cwd: '/work/app' }]);
    assert.equal(notRun, 0);
    assert.deepEqual(results[0]?.differences, []);
    assert.equal(results[0]?.failure, undefined);
    assert.match(log.join('\n'), /app: cargo add -- serde@1\.0\.200/u);
  });

  it('reports a refusal in Cargo’s words and goes on with the other steps', async () => {
    let call = 0;
    const run: CommandRunner = () =>
      Promise.resolve(
        ++call === 1
          ? { code: 101, output: 'error: could not find `nope` in registry `crates-io`\n' }
          : { code: 0, output: '' },
      );
    const after = project(dependency({ baseline: '1.0.200', requirement: '1.0.200' }));
    const { results } = await runPlan(
      { skipped: [], steps: [addStep(), addStep()] },
      ports(run, [after]),
    );

    assert.equal(results.length, 2);
    assert.equal(results[0]?.failure?.code, 101);
    assert.match(results[0]?.failure?.summary ?? '', /could not find `nope`/u);
    assert.equal(results[1]?.failure, undefined);
  });

  it('says so when a command failed after it had already changed Cargo.toml', async () => {
    const run: CommandRunner = () =>
      Promise.resolve({ code: 101, output: 'error: failed to select a version\n' });
    const changed = project(dependency({ baseline: '1.0.95', requirement: '1.0.200' }));
    const { results } = await runPlan({ skipped: [], steps: [addStep()] }, ports(run, [changed]));

    assert.equal(results[0]?.failure?.code, 101);
    assert.match(
      results[0]?.differences.join(' ') ?? '',
      /Cargo.toml was changed before the error: serde is now 1\.0\.200 in app, not 1/u,
    );
  });

  it('stops between steps when cancelled, counting those it did not run', async () => {
    let cancelled = false;
    const run: CommandRunner = () => {
      cancelled = true;
      return Promise.resolve({ code: 0, output: '' });
    };
    const after = project(dependency({ baseline: '1.0.200', requirement: '1.0.200' }));
    const outcome = await runPlan(
      { skipped: [], steps: [addStep(), addStep(), addStep()] },
      { ...ports(run, [after]), cancelled: () => cancelled },
    );

    assert.equal(outcome.results.length, 1);
    assert.equal(outcome.notRun, 2);
  });

  it('refuses a step whose command cannot be built, without running anything', async () => {
    let ran = false;
    const run: CommandRunner = () => {
      ran = true;
      return Promise.resolve({ code: 0, output: '' });
    };
    const bad: PlannedStep = {
      ...addStep(),
      change: { kind: 'runtime', name: '--git=x', type: 'add', version: '1.0.0' },
    };
    const { results } = await runPlan({ skipped: [], steps: [bad] }, ports(run, [BEFORE]));

    assert.equal(ran, false);
    assert.match(results[0]?.failure?.summary ?? '', /not a valid crate name/u);
  });

  it('keeps a planted secret out of the log and the summary', async () => {
    const secret = 'PLANTED-tok-S3CR3T-7c1e-xyzzy';
    const run: CommandRunner = () =>
      Promise.resolve({
        code: 101,
        output: `error: failed to fetch https://deploy:${secret}@index.example.test/x\ntoken = "${secret}"\n`,
      });
    const log: string[] = [];
    const { results } = await runPlan(
      { skipped: [], steps: [addStep()] },
      ports(run, [BEFORE], log),
    );

    assert.doesNotMatch(log.join('\n'), leakPattern(secret, `deploy:${secret}`));
    assert.doesNotMatch(
      results[0]?.failure?.summary ?? '',
      leakPattern(secret, `deploy:${secret}`),
    );
  });
});

describe('summarizeFailure', () => {
  it('starts at the first error and keeps Cargo’s words, shortened', () => {
    const output = [
      '    Updating index',
      'error: failed to select a version for the requirement `x = "^9"`',
      'candidate versions found which didn’t match: 1.0.0',
      'location searched: registry `crates-io`',
      'required by package `app v0.1.0`',
      ...Array.from({ length: 30 }, (_, index) => `more ${String(index)}`),
    ].join('\n');
    const summary = summarizeFailure(output);

    assert.match(summary, /^error: failed to select a version/u);
    assert.ok(summary.split('\n').length <= 8);
    assert.doesNotMatch(summary, /Updating index/u);
    assert.ok(summarizeFailure('x'.repeat(5000)).length <= 800);
  });

  it('reduces an address to its host', () => {
    assert.equal(
      summarizeFailure('error: failed to fetch https://user:pw@index.example.test/path?token=1'),
      'error: failed to fetch index.example.test',
    );
  });
});

describe('reportRun', () => {
  const ok = (step: PlannedStep, differences: string[] = []) => ({ differences, step });

  it('is quiet about a clean run, and warns when the result is not what was chosen', () => {
    assert.deepEqual(reportRun('Installing serde 1.0.200', [ok(addStep())], []), {
      level: 'information',
      message: 'Installing serde 1.0.200 finished.',
    });

    const odd = reportRun(
      'Installing serde',
      [ok(addStep(), ['Cargo wrote ^1 for serde in app, not 1.'])],
      [],
    );

    assert.equal(odd.level, 'warning');
    assert.match(odd.message, /finished, but the result is not what was chosen\. Cargo wrote/u);
  });

  it('is an error when Cargo refused, quoting what it said and pointing at the output', () => {
    const report = reportRun(
      'Installing serde',
      [
        {
          differences: [],
          failure: { code: 101, summary: 'error: no such crate' },
          step: addStep(),
        },
      ],
      [],
    );

    assert.equal(report.level, 'error');
    assert.match(report.message, /failed in app \(exit code 101\)\. error: no such crate/u);
    assert.equal(report.showOutput, true);
  });

  it('names the first few projects Cargo refused in, and counts the rest', () => {
    const failing = Array.from({ length: 8 }, (_, index) => {
      const name = `member-${String(index + 1)}`;
      const step = addStep();

      return {
        differences: [],
        failure: { code: 101, summary: 'error: no such crate' },
        step: {
          ...step,
          project: { ...step.project, name, uri: `file:///work/${name}/Cargo.toml` },
        },
      };
    });
    const report = reportRun('Installing serde', failing, []);

    assert.match(
      report.message,
      /^Installing serde failed in member-1 \(exit code 101\), member-2 \(exit code 101\), member-3 \(exit code 101\), member-4 \(exit code 101\), member-5 \(exit code 101\) and 3 more\. /u,
    );
    assert.doesNotMatch(report.message, /member-6/u);
  });

  it('says what was left alone and why, and what was not done because nothing could be', () => {
    const left = reportRun(
      'Updating serde',
      [ok(addStep())],
      [{ name: 'serde', project: 'b', reason: 'Inherited from [workspace.dependencies].' }],
    );
    const nothing = reportRun(
      'Updating serde',
      [],
      [{ name: 'serde', project: 'b', reason: 'No Cargo.lock: …' }],
    );

    assert.equal(left.level, 'warning');
    assert.match(left.message, /Left alone: serde in b: Inherited/u);
    assert.equal(nothing.level, 'warning');
    assert.match(nothing.message, /^Nothing was changed\. serde in b: No Cargo\.lock/u);
    assert.equal(reportRun('x', [], []).message, 'Nothing to change.');
  });

  it('adds the cancel notice and turns a clean run into a warning', () => {
    const report = reportRun('Updating', [ok(addStep())], [], 2);

    assert.equal(report.level, 'warning');
    assert.match(report.message, /Stopped because you cancelled: 2 steps not run/u);
  });
});

describe('a [workspace.dependencies] change on disk', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'top-marks-cargo-workspace-step-'));
  });

  afterEach(() => {
    rmSync(root, { force: true, recursive: true });
  });

  // A committed `Cargo.lock` link was kept by reading through it, and after a failed `cargo update
  // --workspace` its target was copied into the workspace.
  it('stops before anything is written or run when Cargo.lock is a link', async function () {
    const work = path.join(root, 'ws');
    const other = path.join(root, 'other');
    const manifest = '[workspace]\nmembers = []\n[workspace.dependencies]\nserde = "1"\n';
    const lock = '# another project\nversion = 4\n';
    mkdirSync(work);
    mkdirSync(other);
    writeFileSync(path.join(work, 'Cargo.toml'), manifest);
    writeFileSync(path.join(other, 'Cargo.lock'), lock);

    try {
      symlinkSync(path.join(other, 'Cargo.lock'), path.join(work, 'Cargo.lock'));
    } catch {
      this.skip();
    }

    const calls: string[] = [];
    const run: CommandRunner = (invocation) => {
      calls.push(invocation.args.join(' '));
      return Promise.resolve({ code: 101, output: 'error: failed\n' });
    };
    const root_ = { ...project(), relativePath: 'Cargo.toml', uri: 'file:///ws/Cargo.toml' };
    const { results } = await runPlan(
      {
        skipped: [],
        steps: [
          {
            change: { key: 'serde', name: 'serde', requirement: '2', type: 'workspace' },
            expectations: [],
            project: root_,
          },
        ],
      },
      {
        directoryOf: () => work,
        edits: { hasUnsavedChanges: () => false, workspaceFolders: [work] },
        executable: '/usr/bin/cargo',
        log: () => undefined,
        readProjects: () => Promise.resolve([root_]),
        run,
      },
    );

    assert.match(results[0]?.failure?.summary ?? '', /Cargo\.lock is a symbolic link/u);
    assert.doesNotMatch(results[0]?.failure?.summary ?? '', /put back/u, 'nothing was changed');
    assert.ok(!(results[0]?.failure?.summary ?? '').includes(other), 'the target is not named');
    assert.deepEqual(calls, []);
    assert.equal(readFileSync(path.join(work, 'Cargo.toml'), 'utf8'), manifest);
    assert.ok(lstatSync(path.join(work, 'Cargo.lock')).isSymbolicLink());
    assert.equal(readFileSync(path.join(other, 'Cargo.lock'), 'utf8'), lock);
  });
});
