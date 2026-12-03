import assert from 'node:assert/strict';

import type {
  CommandResult,
  CommandRunner,
  Invocation,
} from '../../../../src/family/extension/commandRunner';
import type { Plan, PlannedStep } from '../extension/changePlan';
import { allowDependencyMoves } from '../extension/changePlan';
import {
  checkExpectations,
  offerDependencyMoves,
  reportRun,
  runPlan,
} from '../extension/changeRun';
import type { StepOutcome } from '../extension/changeRun';
import type { ProjectSummary } from '../shared/model';
import { locked, projectOf } from './support/projects';

const updateStep = (project: ProjectSummary, names: string[], version: string): PlannedStep => ({
  change: { names, type: 'update' },
  expectations: names.map((name) => ({ before: '1.0.0', name, version })),
  project,
});

const requireStep = (project: ProjectSummary, version: string, noUpdate = false): PlannedStep => ({
  change: { kind: 'runtime', name: 'acme/one', noUpdate, type: 'require', version },
  expectations: [{ before: '1.0.0', constraint: `^${version}`, name: 'acme/one', version }],
  project,
});

describe('checkExpectations', () => {
  const step = requireStep(projectOf('app', []), '1.4.0');

  it('is silent when the lock says what was chosen, however the version is spelled', () => {
    const after = [projectOf('app', [locked('acme/one', 'v1.4.0', { constraint: '^1.4.0' })])];

    assert.deepEqual(checkExpectations(step, after), []);
  });

  it('says when Composer locked a higher release, naming the constraint that allowed it', () => {
    const after = [projectOf('app', [locked('acme/one', '1.9.2', { constraint: '^1.4.0' })])];

    assert.deepEqual(checkExpectations(step, after), [
      'Composer locked acme/one 1.9.2 in app, the highest ^1.4.0 allows, not 1.4.0.',
    ]);
  });

  it('says when Composer locked something else, and when it left the lock where it was', () => {
    assert.deepEqual(checkExpectations(step, [projectOf('app', [locked('acme/one', '1.2.0')])]), [
      'Composer locked acme/one 1.2.0 in app, not 1.4.0.',
    ]);
    assert.deepEqual(checkExpectations(step, [projectOf('app', [locked('acme/one', '1.0.0')])]), [
      "Composer locked acme/one 1.0.0 in app, not 1.4.0. It stayed where it was; Composer's output says why.",
    ]);
  });

  it('says when the lock no longer lists the package, or the package is no longer declared', () => {
    assert.deepEqual(
      checkExpectations(step, [
        projectOf('app', [
          { constraint: '^1.4.0', kind: 'runtime', local: false, name: 'acme/one' },
        ]),
      ]),
      ['composer.lock does not list acme/one for app after the change.'],
    );
    assert.deepEqual(checkExpectations(step, [projectOf('app', [])]), [
      'acme/one is no longer declared in app.',
    ]);
  });

  it('says when the project could not be read again', () => {
    assert.deepEqual(checkExpectations(step, []), [
      'app could not be read again after the change.',
    ]);
  });

  it('checks only the constraint in a project with no lock, where Composer was told to change nothing else', () => {
    const manifestOnly = requireStep(projectOf('lib', [], { hasLock: false }), '1.4.0', true);
    const wrote = (constraint: string): ProjectSummary[] => [
      projectOf('lib', [{ constraint, kind: 'runtime', local: false, name: 'acme/one' }], {
        hasLock: false,
      }),
    ];

    assert.deepEqual(checkExpectations(manifestOnly, wrote('^1.4.0')), []);
    assert.deepEqual(checkExpectations(manifestOnly, wrote('1.4.0')), [
      'Composer wrote 1.4.0 for acme/one in lib, not ^1.4.0.',
    ]);
  });

  it('checks that a removed package is gone', () => {
    const removal: PlannedStep = {
      change: { kind: 'runtime', name: 'acme/one', noUpdate: false, type: 'remove' },
      expectations: [{ name: 'acme/one', removed: true }],
      project: projectOf('app', []),
    };

    assert.deepEqual(checkExpectations(removal, [projectOf('app', [])]), []);
    assert.deepEqual(
      checkExpectations(removal, [projectOf('app', [locked('acme/one', '1.0.0')])]),
      ['acme/one is still declared in app.'],
    );
  });
});

describe('runPlan', () => {
  const app = projectOf('app', [locked('acme/one', '1.0.0')]);
  const lib = projectOf('lib', [locked('acme/one', '1.0.0')]);

  function harness(options: {
    readonly after?: (call: number) => ProjectSummary[];
    readonly results?: (invocation: Invocation, call: number) => CommandResult;
  }): {
    readonly events: string[];
    readonly logged: string[];
    readonly ports: Parameters<typeof runPlan>[1];
  } {
    const events: string[] = [];
    const logged: string[] = [];
    let calls = 0;
    const run: CommandRunner = async (invocation, cwd) => {
      const call = calls++;
      events.push(`start ${call} ${cwd}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      events.push(`end ${call}`);
      return (
        options.results?.(invocation, call) ?? {
          code: 0,
          output: `ran ${invocation.args[0] ?? ''}`,
        }
      );
    };
    let reads = 0;

    return {
      events,
      logged,
      ports: {
        directoryOf: (project) => `/ws/${project.name}`,
        executable: '/opt/composer',
        log: (text) => logged.push(text),
        readProjects: () => Promise.resolve(options.after?.(reads++) ?? [app, lib]),
        readRepositories: () => Promise.resolve(new Map()),
        run,
      },
    };
  }

  it('runs one command at a time, in order, each in its own project folder', async () => {
    const { events, ports } = harness({});
    const plan: Plan = {
      skipped: [],
      steps: [updateStep(app, ['acme/one'], '1.0.0'), updateStep(lib, ['acme/one'], '1.0.0')],
    };

    await runPlan(plan, ports);

    assert.deepEqual(events, ['start 0 /ws/app', 'end 0', 'start 1 /ws/lib', 'end 1']);
  });

  const threeSteps: Plan = {
    skipped: [],
    steps: [
      updateStep(app, ['acme/one'], '1.0.0'),
      updateStep(lib, ['acme/one'], '1.0.0'),
      updateStep(app, ['acme/one'], '1.0.0'),
    ],
  };

  it('runs one of three steps when cancelled after the first, skips two and reports two', async () => {
    const { events, ports } = harness({});

    // The user presses Cancel while the first command runs.
    const { notRun, results } = await runPlan(threeSteps, {
      ...ports,
      cancelled: () => events.includes('start 0 /ws/app'),
    });

    assert.equal(results.length, 1);
    assert.equal(notRun, 2);
    assert.deepEqual(events, ['start 0 /ws/app', 'end 0']);
    assert.equal(results[0]?.failure, undefined);
    assert.deepEqual(reportRun('Updating', results, [], notRun), {
      level: 'warning',
      message:
        'Updating finished. Stopped because you cancelled: 2 steps not run, after the one under way finished.',
    });
  });

  it('finishes the step under way and reports none left when cancelled during the last', async () => {
    const { events, ports } = harness({});

    const { notRun, results } = await runPlan(threeSteps, {
      ...ports,
      cancelled: () => events.includes('start 2 /ws/app'),
    });

    assert.equal(results.length, 3);
    assert.equal(notRun, 0);
    assert.deepEqual(reportRun('Updating', results, [], notRun), {
      level: 'information',
      message: 'Updating finished.',
    });
  });

  it('changes nothing about a plan that is not cancelled', async () => {
    const { ports } = harness({});

    for (const cancelled of [undefined, () => false]) {
      const { notRun, results } = await runPlan(threeSteps, {
        ...ports,
        ...(cancelled ? { cancelled } : {}),
      });

      assert.equal(results.length, 3);
      assert.equal(notRun, 0);
    }
  });

  it('says how many steps a cancel left, even when none ran', async () => {
    const { ports } = harness({});
    const plan: Plan = {
      skipped: [],
      steps: [updateStep(app, ['acme/one'], '1.0.0'), updateStep(lib, ['acme/one'], '1.0.0')],
    };
    const { notRun, results } = await runPlan(plan, { ...ports, cancelled: () => true });

    assert.deepEqual(results, []);
    assert.deepEqual(reportRun('Updating', results, [], notRun), {
      level: 'warning',
      message:
        'Nothing to change. Stopped because you cancelled: 2 steps not run, after the one under way finished.',
    });
    assert.deepEqual(reportRun('Updating', [], [], 0), {
      level: 'information',
      message: 'Nothing to change.',
    });
  });

  it('builds each command with the executable it was given', async () => {
    const seen: Invocation[] = [];
    const { ports } = harness({
      results: (invocation) => {
        seen.push(invocation);
        return { code: 0, output: '' };
      },
    });

    await runPlan({ skipped: [], steps: [requireStep(app, '1.0.0')] }, ports);

    assert.deepEqual(seen, [
      {
        args: ['require', '--no-interaction', '--no-ansi', '--no-progress', 'acme/one:^1.0.0'],
        command: '/opt/composer',
      },
    ]);
  });

  it('reads the projects again after every step that succeeded, and reports a result that differs', async () => {
    const { ports } = harness({
      after: (read) =>
        read === 0
          ? [projectOf('app', [locked('acme/one', '1.0.0', { constraint: '^1.0.0' })]), lib]
          : [app, projectOf('lib', [locked('acme/one', '1.0.0')])],
    });
    const step = requireStep(app, '1.0.0');

    const { results: outcomes } = await runPlan(
      { skipped: [], steps: [step, updateStep(lib, ['acme/one'], '1.3.0')] },
      ports,
    );

    assert.deepEqual(outcomes[0]?.differences, []);
    assert.deepEqual(outcomes[1]?.differences, [
      "Composer locked acme/one 1.0.0 in lib, not 1.3.0. It stayed where it was; Composer's output says why.",
    ]);
  });

  it('shows what Composer said when it refused, keeps going with the next project and does not read back', async () => {
    let reads = 0;
    const { events, ports } = harness({
      results: (_, call) =>
        call === 0
          ? {
              code: 2,
              output:
                'Your requirements could not be resolved\n\n  Problem 1\n    - nothing matches\n',
            }
          : { code: 0, output: 'fine' },
    });
    const counting = { ...ports, readProjects: () => ((reads += 1), ports.readProjects()) };

    const { results: outcomes } = await runPlan(
      {
        skipped: [],
        steps: [updateStep(app, ['acme/one'], '1.4.0'), updateStep(lib, ['acme/one'], '1.0.0')],
      },
      counting,
    );

    assert.equal(outcomes[0]?.failure?.code, 2);
    assert.match(outcomes[0]?.failure?.summary ?? '', /Problem 1/u);
    assert.equal(outcomes[1]?.failure, undefined);
    assert.equal(reads, 1);
    assert.equal(events.filter((event) => event.startsWith('start')).length, 2);
  });

  it('logs each command and its output, with each address reduced to its host', async () => {
    const { logged, ports } = harness({
      results: () => ({
        code: 0,
        output: 'Downloading https://user:token@repo.example.test/x.zip',
      }),
    });

    await runPlan({ skipped: [], steps: [updateStep(app, ['acme/one'], '1.0.0')] }, ports);

    assert.ok(logged.some((line) => line.startsWith('app: composer update')));
    assert.ok(logged.some((line) => line.includes('Downloading repo.example.test')));
    assert.ok(logged.every((line) => !/token|x\.zip/u.test(line)));
  });

  it('turns a command it will not build into a failure instead of running it', async () => {
    const { events, ports } = harness({});
    const bad: PlannedStep = {
      change: { kind: 'runtime', name: '--no-plugins', noUpdate: false, type: 'remove' },
      expectations: [],
      project: app,
    };

    const { results: outcomes } = await runPlan({ skipped: [], steps: [bad] }, ports);

    assert.deepEqual(events, []);
    assert.match(outcomes[0]?.failure?.summary ?? '', /not a valid package name/u);
  });

  it('reports a read-back that failed rather than assuming the result', async () => {
    const { ports } = harness({});
    const { results: outcomes } = await runPlan(
      { skipped: [], steps: [updateStep(app, ['acme/one'], '1.0.0')] },
      {
        ...ports,
        readProjects: () => Promise.reject(new Error('disk gone')),
      },
    );

    assert.deepEqual(outcomes[0]?.differences, [
      'app could not be read again after the change: disk gone',
    ]);
  });
});

describe('reportRun', () => {
  const app = projectOf('app', []);
  const step = updateStep(app, ['acme/one'], '1.4.0');
  const ok: StepOutcome = { differences: [], step };

  it('says it finished when every step did what was chosen', () => {
    assert.deepEqual(reportRun('Updating acme/one', [ok], []), {
      level: 'information',
      message: 'Updating acme/one finished.',
    });
  });

  it('warns, with the difference, when the result is not what was chosen', () => {
    const report = reportRun(
      'Updating acme/one',
      [{ differences: ['Composer locked acme/one 1.2.0 in app, not 1.4.0.'], step }],
      [],
    );

    assert.equal(report.level, 'warning');
    assert.equal(report.showOutput, undefined);
    assert.match(
      report.message,
      /^Updating acme\/one finished, but the result is not what was chosen\./u,
    );
    assert.match(report.message, /Composer locked acme\/one 1\.2\.0 in app, not 1\.4\.0\./u);
  });

  it("offers the output when a difference says Composer's output says why", () => {
    const stayed = checkExpectations(updateStep(app, ['acme/one'], '1.4.0'), [
      projectOf('app', [locked('acme/one', '1.0.0')]),
    ]);
    const report = reportRun('Updating acme/one', [{ differences: stayed, step }], []);

    assert.equal(report.level, 'warning');
    assert.match(report.message, /Composer's output says why\./u);
    assert.equal(report.showOutput, true);
  });

  it('names what was left alone and why', () => {
    const report = reportRun(
      'Updating 2 packages',
      [ok],
      [
        {
          name: 'acme/major',
          project: 'app',
          reason: 'Needs a new constraint: 2.0.0 is outside ^1.0.',
        },
      ],
    );

    assert.equal(report.level, 'warning');
    assert.match(report.message, /acme\/major in app: Needs a new constraint/u);
  });

  it('shows what Composer said when it refused, and where', () => {
    const report = reportRun(
      'Updating acme/one',
      [
        { differences: [], failure: { code: 2, summary: 'Problem 1\n- nothing matches' }, step },
        {
          differences: [],
          failure: { code: 1, summary: 'something else' },
          step: updateStep(projectOf('lib', []), ['acme/one'], '1.4.0'),
        },
      ],
      [],
    );

    assert.equal(report.level, 'error');
    assert.match(
      report.message,
      /^Updating acme\/one failed in app \(exit code 2\), lib \(exit code 1\)\./u,
    );
    // One line, because a notification collapses breaks; the rest is a button away.
    assert.match(report.message, /Problem 1: nothing matches\./u);
    assert.doesNotMatch(report.message, /\n/u);
    assert.doesNotMatch(report.message, /something else/u);
    assert.equal(report.showOutput, true);
  });

  it('says nothing changed when everything was left out', () => {
    const report = reportRun(
      'Updating acme/one',
      [],
      [{ name: 'acme/one', project: 'app', reason: 'Declared twice.' }],
    );

    assert.equal(report.level, 'warning');
    assert.match(report.message, /^Nothing was changed\./u);
    assert.match(report.message, /acme\/one in app: Declared twice\./u);
  });
});

describe('offering to move dependencies', () => {
  const app = projectOf('app', [locked('acme/one', '1.0.0')]);
  const HELD =
    'Your requirements could not be resolved.\n  Problem 1\n    - acme/one 2.0.0 requires acme/dep ^2.0 -> found acme/dep[2.0.0] but the package is fixed to 1.0.0 (lock file version) by a partial update and that version does not match.\n\nUse the option --with-all-dependencies (-W) to allow upgrades.';
  const refused = async (step: PlannedStep, output: string): Promise<StepOutcome[]> =>
    (
      await runPlan(
        { skipped: [], steps: [step] },
        {
          directoryOf: () => '/ws/app',
          executable: '/opt/composer',
          log: () => undefined,
          readProjects: () => Promise.resolve([app]),
          readRepositories: () => Promise.resolve(new Map()),
          run: () => Promise.resolve({ code: 2, output }),
        },
      )
    ).results;

  it('notes which refusal is a package held by a partial update, and no other', async () => {
    const step = requireStep(app, '2.0.0');

    assert.equal((await refused(step, HELD))[0]?.failure?.heldByPartialUpdate, true);
    assert.equal(
      (await refused(step, 'Root composer.json requires acme/one ^9.0.0 but nothing matches.'))[0]
        ?.failure?.heldByPartialUpdate,
      undefined,
    );
  });

  it('offers the same change with --update-with-dependencies, showing the exact command', async () => {
    const offer = offerDependencyMoves(await refused(requireStep(app, '2.0.0'), HELD));

    assert.ok(offer);
    assert.deepEqual(
      offer.plan.steps.map((step) => step.change),
      [
        {
          kind: 'runtime',
          name: 'acme/one',
          noUpdate: false,
          type: 'require',
          version: '2.0.0',
          withDependencies: true,
        },
      ],
    );
    assert.deepEqual(offer.plan.skipped, []);
    assert.match(
      offer.detail,
      /app:\n {2}composer require --no-interaction --no-ansi --no-progress --update-with-dependencies acme\/one:\^2\.0\.0/u,
    );
    assert.match(offer.detail, /not --with-all-dependencies/u);
  });

  it('offers an update the same way, and only the steps that were held', async () => {
    const held = await refused(updateStep(app, ['acme/one', 'acme/two'], '2.0.0'), HELD);
    const other = await refused(updateStep(projectOf('lib', []), ['acme/one'], '2.0.0'), 'No.');
    const offer = offerDependencyMoves([...held, ...other]);

    assert.deepEqual(
      offer?.plan.steps.map((step) => [step.project.name, step.change]),
      [['app', { names: ['acme/one', 'acme/two'], type: 'update', withDependencies: true }]],
    );
  });

  it('does not offer the same command again when the retry is refused for the same reason', async () => {
    const retry = allowDependencyMoves(requireStep(app, '2.0.0'));

    assert.ok(retry);
    assert.equal(offerDependencyMoves(await refused(retry, HELD)), undefined);
  });

  it('makes no offer when nothing was held, for a removal, or when the step succeeded', async () => {
    const removal: PlannedStep = {
      change: { kind: 'runtime', name: 'acme/one', noUpdate: false, type: 'remove' },
      expectations: [{ name: 'acme/one', removed: true }],
      project: app,
    };

    assert.equal(offerDependencyMoves([]), undefined);
    assert.equal(
      offerDependencyMoves([{ differences: [], step: updateStep(app, ['a/b'], '1.0.0') }]),
      undefined,
    );
    assert.equal(offerDependencyMoves(await refused(removal, HELD)), undefined);
    assert.equal(offerDependencyMoves(await refused(requireStep(app, '2.0.0'), 'No.')), undefined);
  });
});

describe('what a consolidation expects', () => {
  const app = projectOf('app', []);
  const step: PlannedStep = {
    change: {
      constraint: '^1.6',
      kind: 'runtime',
      name: 'acme/one',
      noUpdate: false,
      type: 'require',
    },
    expectations: [{ constraint: '^1.6', name: 'acme/one' }],
    project: app,
  };

  it('is that the manifest says the constraint that was written, whatever the lock says', () => {
    assert.deepEqual(
      checkExpectations(step, [
        projectOf('app', [locked('acme/one', '1.9.0', { constraint: '^1.6' })]),
      ]),
      [],
    );
    assert.deepEqual(
      checkExpectations(step, [
        projectOf('app', [locked('acme/one', '1.9.0', { constraint: '^1.2' })]),
      ]),
      ['Composer wrote ^1.2 for acme/one in app, not ^1.6.'],
    );
    assert.deepEqual(
      checkExpectations(step, [
        projectOf(
          'app',
          [{ constraint: '^1.6', kind: 'runtime', local: false, name: 'acme/one' }],
          { hasLock: false },
        ),
      ]),
      [],
    );
  });

  it('is that the package is still declared', () => {
    assert.deepEqual(checkExpectations(step, [projectOf('app', [])]), [
      'acme/one is no longer declared in app.',
    ]);
  });

  it('names a package left out as a whole without inventing a project for it', () => {
    const report = reportRun(
      'Consolidating 1 package',
      [],
      [{ name: 'acme/one', reason: 'Left out: dev-main in app cannot be compared.' }],
    );

    assert.equal(report.level, 'warning');
    assert.equal(
      report.message,
      'Nothing was changed. acme/one: Left out: dev-main in app cannot be compared.',
    );
  });
});
