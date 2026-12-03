import assert from 'node:assert/strict';

import type { CommandResult, Invocation } from '../../../../src/family/extension/commandRunner';
import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import type { Plan } from '../extension/changePlan';
import type { PackageInstall } from '../shared/model';
import {
  planConsolidate,
  planCreateLock,
  planInstall,
  planUninstall,
} from '../extension/changePlan';
import { reportRun, runPlan, summarizeFailure } from '../extension/changeRun';
import type { RunPorts } from '../extension/changeRun';
import { buildInstalledPackages } from '../extension/installedPackages';
import { discoverProjects } from '../extension/projects';
import { MemoryFiles } from './support/files';

const GO = '/usr/local/go/bin/go';
const SUM = 'example.test/alpha v1.0.0 h1:AAAA=\nexample.test/alpha v1.0.0/go.mod h1:BBBB=\n';

const mod = (lines: string[], go = '1.21', extra: string[] = []) =>
  ['module example.test/app', '', `go ${go}`, ...extra, '', ...lines, ''].join('\n');

/** A workspace in memory that a scripted Go changes, so a run is judged by what is left in it. */
class World {
  public readonly files: Map<string, string>;
  public readonly ran: string[] = [];

  public constructor(initial: Record<string, string>) {
    this.files = new Map(Object.entries(initial).map(([name, text]) => [`/ws/${name}`, text]));
  }

  public get = (name: string): string | undefined => this.files.get(`/ws/${name}`);
  public set = (name: string, text: string): void => void this.files.set(`/ws/${name}`, text);

  public discover = () => discoverProjects(new MemoryFiles(this.files));

  public ports(
    script: (invocation: Invocation, world: World) => CommandResult | undefined,
    extra: Partial<RunPorts> = {},
  ): RunPorts {
    return {
      directoryOf: (project) => project.uri.replace(/\/go\.mod$/u, ''),
      executable: GO,
      log: () => undefined,
      read: this.discover,
      run: (invocation) => {
        this.ran.push(invocation.args.join(' '));

        return Promise.resolve(script(invocation, this) ?? { code: 1, output: 'unscripted' });
      },
      ...extra,
    };
  }

  public async plan<Result>(make: (input: Awaited<ReturnType<World['view']>>) => Result) {
    return make(await this.view());
  }

  public async view() {
    const { projects } = await this.discover();

    return {
      packages: buildInstalledPackages(projects, new Map()),
      projects,
      uri: (name: string) => projects.find((p) => p.name === name)?.uri ?? '',
    };
  }
}

const outcomeOf = async (plan: Plan, ports: RunPorts) => (await runPlan(plan, ports)).results[0];

describe('runPlan: get', () => {
  const base = () =>
    new World({
      'go.mod': mod([
        'require (',
        '\texample.test/alpha v1.0.0',
        '\texample.test/beta v0.1.0',
        ')',
      ]),
      'go.sum': SUM,
    });

  it('runs go get for the module and version, in the project’s folder, and finds the result as chosen', async () => {
    const world = base();
    const plan = await world.plan((v) =>
      planInstall({
        id: 'example.test/alpha',
        projectUris: [v.uri('example.test/app')],
        projects: v.projects,
        version: 'v1.1.0',
      }),
    );
    const outcome = await outcomeOf(
      plan,
      world.ports((_invocation, w) => {
        w.set('go.mod', (w.get('go.mod') ?? '').replace('alpha v1.0.0', 'alpha v1.1.0'));

        return { code: 0, output: `go: upgraded example.test/alpha v1.0.0 => v1.1.0\n` };
      }),
    );

    assert.deepEqual(world.ran, ['get -- example.test/alpha@v1.1.0']);
    assert.deepEqual(outcome?.differences, []);
    assert.deepEqual(outcome?.alsoChanged, []);
    assert.equal(outcome?.failure, undefined);
  });

  it('reports every other requirement Go moved, and a go line or toolchain line it changed', async () => {
    const world = base();
    const plan = await world.plan((v) =>
      planInstall({
        id: 'example.test/beta',
        projectUris: [v.uri('example.test/app')],
        projects: v.projects,
        version: 'v0.2.0',
      }),
    );
    const outcome = await outcomeOf(
      plan,
      world.ports((_invocation, w) => {
        w.set(
          'go.mod',
          mod(
            [
              'require (',
              '\texample.test/alpha v1.2.0',
              '\texample.test/beta v0.2.0',
              '\texample.test/new v0.0.1 // indirect',
              ')',
            ],
            '1.23',
            ['', 'toolchain go1.23.4'],
          ),
        );

        return { code: 0, output: '' };
      }),
    );

    assert.deepEqual(outcome?.differences, []);
    assert.deepEqual(outcome?.alsoChanged, [
      'example.test/alpha v1.0.0 → v1.2.0',
      'example.test/new added at v0.0.1',
      'the go line 1.21 → 1.23',
      'the toolchain line none → go1.23.4',
    ]);
    assert.equal(outcome?.changedGoLines, true);
  });

  it('says a module nothing imports lands as // indirect, which the Installed list does not show', async () => {
    const world = new World({ 'go.mod': mod([]), 'go.sum': '' });
    const plan = await world.plan((v) =>
      planInstall({
        id: 'example.test/alpha',
        projectUris: [v.uri('example.test/app')],
        projects: v.projects,
        version: 'v1.0.0',
      }),
    );
    const outcome = await outcomeOf(
      plan,
      world.ports((_invocation, w) => {
        w.set('go.mod', mod(['require example.test/alpha v1.0.0 // indirect']));

        return { code: 0, output: '' };
      }),
    );

    assert.deepEqual(outcome?.differences, []);
    assert.match(outcome?.notes.join(' ') ?? '', /\/\/ indirect.*imports it/u);
  });

  it('says what Go left when it recorded another version than the one chosen, or none', async () => {
    const world = base();
    const plan = await world.plan((v) =>
      planInstall({
        id: 'example.test/alpha',
        projectUris: [v.uri('example.test/app')],
        projects: v.projects,
        version: 'v1.1.0',
      }),
    );
    const other = await outcomeOf(
      plan,
      world.ports((_invocation, w) => {
        w.set('go.mod', (w.get('go.mod') ?? '').replace('alpha v1.0.0', 'alpha v1.3.0'));

        return { code: 0, output: '' };
      }),
    );
    const none = await outcomeOf(
      plan,
      world.ports(() => ({ code: 0, output: '' })),
    );

    assert.match(other?.differences.join(' ') ?? '', /recorded v1\.3\.0.*not v1\.1\.0/u);
    assert.match(none?.differences.join(' ') ?? '', /still v1\.3\.0|not v1\.1\.0/u);
  });

  it('shows Go’s own words when it refuses, hides what is secret in them, and notices a go.mod it changed before failing', async () => {
    const world = base();
    const plan = await world.plan((v) =>
      planInstall({
        id: 'example.test/alpha',
        projectUris: [v.uri('example.test/app')],
        projects: v.projects,
        version: 'v1.1.0',
      }),
    );
    const failed = await outcomeOf(
      plan,
      world.ports(() => ({
        code: 1,
        output:
          'go: downloading example.test/alpha v1.1.0\ngo: example.test/alpha@v1.1.0: reading https://alice:S3CRET-TOKEN@proxy.example/example.test/alpha/@v/v1.1.0.info: 404 Not Found\n',
      })),
    );

    assert.equal(failed?.failure?.code, 1);
    assert.match(failed?.failure?.summary ?? '', /404 Not Found/u);
    assert.match(failed?.failure?.summary ?? '', /proxy\.example/u);
    assertNoLeak(leakPattern('S3CRET-TOKEN', 'alice'), {
      'the summary of a failed get': failed?.failure?.summary ?? '',
    });

    const changed = await outcomeOf(
      plan,
      world.ports((_invocation, w) => {
        w.set('go.mod', (w.get('go.mod') ?? '').replace('alpha v1.0.0', 'alpha v1.1.0'));

        return { code: 1, output: 'go: something failed after writing' };
      }),
    );

    assert.match(changed?.differences.join(' ') ?? '', /go\.mod was changed before the error/u);
  });

  it('only raises: a step already at the version or past it is not run, since going down could take modules down', async () => {
    const world = base();
    const view = await world.view();
    const plan = planConsolidate({
      ids: ['example.test/alpha'],
      packages: [
        {
          consolidation: { kind: 'needed', version: 'v1.1.0' },
          id: 'example.test/alpha',
          installs: [
            {
              ...(view.packages[0]?.installs[0] as PackageInstall),
              consolidation: { kind: 'move', version: 'v1.1.0' },
            },
          ],
          lookup: 'notAsked',
        },
      ],
      projectUris: [view.uri('example.test/app')],
      projects: view.projects,
    });

    world.set('go.mod', (world.get('go.mod') ?? '').replace('alpha v1.0.0', 'alpha v1.5.0'));

    const outcome = await outcomeOf(
      plan,
      world.ports(() => ({ code: 0, output: '' })),
    );

    assert.deepEqual(world.ran, []);
    assert.match(outcome?.notes.join(' ') ?? '', /already requires v1\.5\.0/u);
  });

  it('checks the project again just before the command, and refuses one that became vendored or lost its hashes', async () => {
    const world = base();
    const plan = await world.plan((v) =>
      planInstall({
        id: 'example.test/alpha',
        projectUris: [v.uri('example.test/app')],
        projects: v.projects,
        version: 'v1.1.0',
      }),
    );

    world.set('vendor/modules.txt', '# example.test/alpha v1.0.0\n');

    const vendored = await outcomeOf(
      plan,
      world.ports(() => ({ code: 0, output: '' })),
    );

    assert.match(vendored?.failure?.summary ?? '', /vendor/u);
    assert.deepEqual(world.ran, []);
  });
});

describe('runPlan: drop', () => {
  it('removes the requirement and nothing else, and says when it is still there', async () => {
    const world = new World({
      'go.mod': mod([
        'require (',
        '\texample.test/alpha v1.0.0',
        '\texample.test/beta v0.1.0',
        ')',
      ]),
    });
    const plan = await world.plan((v) =>
      planUninstall({
        id: 'example.test/alpha',
        projectUris: [v.uri('example.test/app')],
        projects: v.projects,
      }),
    );
    const still = await outcomeOf(
      plan,
      world.ports(() => ({ code: 0, output: '' })),
    );

    assert.match(still?.differences.join(' ') ?? '', /example\.test\/alpha is still required/u);

    const done = await outcomeOf(
      plan,
      world.ports((_invocation, w) => {
        w.set('go.mod', mod(['require example.test/beta v0.1.0']));

        return { code: 0, output: '' };
      }),
    );

    assert.deepEqual(done?.differences, []);
    assert.deepEqual(world.ran, [
      'mod edit -droprequire=example.test/alpha',
      'mod edit -droprequire=example.test/alpha',
    ]);
  });
});

describe('runPlan: sum', () => {
  const base = () => new World({ 'go.mod': mod(['require example.test/alpha v1.0.0']) });

  it('creates the hashes and leaves go.mod as it was', async () => {
    const world = base();
    const plan = await world.plan((v) =>
      planCreateLock({ projectUris: [v.uri('example.test/app')], projects: v.projects }),
    );
    const outcome = await outcomeOf(
      plan,
      world.ports((_invocation, w) => {
        w.set('go.sum', SUM);

        return { code: 0, output: '' };
      }),
    );

    assert.deepEqual(world.ran, ['mod download all']);
    assert.deepEqual(outcome?.differences, []);
  });

  it('says so when no go.sum came of it, or when go.mod changed', async () => {
    const world = base();
    const plan = await world.plan((v) =>
      planCreateLock({ projectUris: [v.uri('example.test/app')], projects: v.projects }),
    );
    const none = await outcomeOf(
      plan,
      world.ports(() => ({ code: 0, output: '' })),
    );
    const changed = await outcomeOf(
      plan,
      world.ports((_invocation, w) => {
        w.set('go.sum', SUM);
        w.set('go.mod', mod([]));

        return { code: 0, output: '' };
      }),
    );

    assert.match(none?.differences.join(' ') ?? '', /go\.sum was not created/u);
    assert.match(changed?.differences.join(' ') ?? '', /go\.mod changed/u);
  });

  it('never runs over a go.sum that appeared after the plan was made', async () => {
    const world = base();
    const plan = await world.plan((v) =>
      planCreateLock({ projectUris: [v.uri('example.test/app')], projects: v.projects }),
    );

    world.set('go.sum', SUM);

    const outcome = await outcomeOf(
      plan,
      world.ports(() => ({ code: 0, output: '' })),
    );

    assert.match(outcome?.failure?.summary ?? '', /has a go\.sum now/u);
    assert.deepEqual(world.ran, []);
  });
});

describe('runPlan: stepping', () => {
  it('stops before the next step when the user cancels, and says how many were not run', async () => {
    const world = new World({
      'a/go.mod': mod(['require example.test/alpha v1.0.0']),
      'a/go.sum': SUM,
      'b/go.mod': mod(['require example.test/alpha v1.0.0']),
      'b/go.sum': SUM,
    });
    const view = await world.view();
    const plan = planInstall({
      id: 'example.test/alpha',
      projectUris: view.projects.map((project) => project.uri),
      projects: view.projects,
      version: 'v1.1.0',
    });
    let asked = 0;
    const run = await runPlan(
      plan,
      world.ports(() => ({ code: 0, output: '' }), { cancelled: () => ++asked > 1 }),
    );

    assert.equal(run.results.length, 1);
    assert.equal(run.notRun, 1);
  });

  it('reads again after a project cannot be read, and says so instead of throwing', async () => {
    const world = new World({
      'go.mod': mod(['require example.test/alpha v1.0.0']),
      'go.sum': SUM,
    });
    const plan = await world.plan((v) =>
      planInstall({
        id: 'example.test/alpha',
        projectUris: [v.uri('example.test/app')],
        projects: v.projects,
        version: 'v1.1.0',
      }),
    );
    let reads = 0;
    const outcome = await outcomeOf(
      plan,
      world.ports(() => ({ code: 0, output: '' }), {
        read: () => (++reads > 1 ? Promise.reject(new Error('disk gone')) : world.discover()),
      }),
    );

    assert.match(outcome?.differences.join(' ') ?? '', /could not be read again.*disk gone/u);
  });
});

describe('summarizeFailure', () => {
  it('keeps Go’s first complaint and what follows, never an address’s user name or password', () => {
    const summary = summarizeFailure(
      [
        'go: downloading example.test/a v1.0.0',
        'go: example.test/a@v1.0.0: reading https://bob:HUNTER2@proxy.example/x: 401 Unauthorized',
        'go: example.test/b@v1.0.0: reading https://proxy.example/y: 404 Not Found',
      ].join('\n'),
    );

    assert.match(summary, /401 Unauthorized/u);
    assertNoLeak(leakPattern('HUNTER2', 'bob'), { 'a failure summary': summary });
  });

  it('is cut to a few lines and a few hundred characters', () => {
    const summary = summarizeFailure(`go: ${'x'.repeat(5000)}\n${'go: y\n'.repeat(100)}`);

    assert.ok(summary.length <= 800);
  });
});

describe('reportRun', () => {
  const step = (name: string) => ({
    change: { path: 'example.test/a', type: 'get', version: 'v1.0.0' } as const,
    direction: 'set' as const,
    project: { name, relativePath: `${name}/go.mod`, uri: `file:///${name}/go.mod` },
  });
  const outcome = (name: string, extra: object = {}) => ({
    alsoChanged: [],
    changedGoLines: false,
    differences: [],
    notes: [],
    step: step(name),
    ...extra,
  });

  it('is plain information when the result is what was chosen, and lists what else Go changed', () => {
    assert.deepEqual(reportRun('Updating example.test/a', [outcome('p')], []), {
      level: 'information',
      message: 'Updating example.test/a finished.',
    });

    const also = reportRun(
      'Updating example.test/a',
      [outcome('p', { alsoChanged: ['example.test/b v1.0.0 → v1.2.0'] })],
      [],
    );

    assert.equal(also.level, 'information');
    assert.match(also.message, /Go also changed in p: example\.test\/b v1\.0\.0 → v1\.2\.0/u);
  });

  it('is a warning when the go line moved, when a difference remains, and when something was left alone', () => {
    assert.equal(
      reportRun(
        't',
        [outcome('p', { alsoChanged: ['the go line 1.21 → 1.23'], changedGoLines: true })],
        [],
      ).level,
      'warning',
    );
    assert.equal(
      reportRun('t', [outcome('p', { differences: ['x is not y.'] })], []).level,
      'warning',
    );
    assert.equal(
      reportRun('t', [outcome('p')], [{ name: 'm', project: 'q', reason: 'no go.sum.' }]).level,
      'warning',
    );
  });

  it('is an error, naming the project and Go’s words, when a step failed', () => {
    const report = reportRun(
      'Updating m',
      [outcome('p', { failure: { code: 1, summary: 'go: boom' } })],
      [],
    );

    assert.equal(report.level, 'error');
    assert.match(report.message, /failed in p \(exit code 1\)\. go: boom/u);
  });

  it('says nothing was changed, with the reasons, and notes a cancel', () => {
    assert.deepEqual(reportRun('t', [], []), {
      level: 'information',
      message: 'Nothing to change.',
    });
    assert.match(
      reportRun('t', [], [{ name: 'm', project: 'q', reason: 'no go.sum.' }]).message,
      /Nothing was changed\. m in q: no go\.sum\./u,
    );
    assert.match(reportRun('t', [outcome('p')], [], 2).message, /Stopped because you cancelled/u);
  });
});
