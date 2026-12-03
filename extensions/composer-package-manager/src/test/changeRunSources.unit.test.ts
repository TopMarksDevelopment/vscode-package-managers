import assert from 'node:assert/strict';

import type {
  CommandResult,
  CommandRunner,
  Invocation,
} from '../../../../src/family/extension/commandRunner';
import { planAddSource, planRemoveSource } from '../extension/changePlan';
import type { PlannedStep } from '../extension/changePlan';
import { checkSourceExpectation, reportRun, runPlan } from '../extension/changeRun';
import { parseRepositories } from '../extension/repositories';
import type { RepositoryDirective } from '../extension/repositories';
import type { ProjectSummary, RepositorySource } from '../shared/model';
import { projectOf } from './support/projects';

const PLANTED = 'PLANTED-run-S3CR3T-5d2f';
const ADDRESS = 'https://repo.acme.test/packages';
const app = projectOf('app', []);

const declarations = (
  value: unknown,
  project: ProjectSummary = app,
): ReadonlyMap<string, readonly RepositoryDirective[]> =>
  new Map([[project.uri, parseRepositories(value)]]);

const composer = (url: string): Record<string, unknown> => ({ type: 'composer', url });

const adding = (address = ADDRESS, id = 'acme'): PlannedStep => {
  const step = planAddSource({
    address,
    id,
    projects: [app],
    projectUri: app.uri,
    sources: [],
  }).steps[0];

  assert.ok(step);
  return step;
};

const row: RepositorySource = {
  hasCredential: false,
  id: 'acme',
  key: 'app#0',
  project: { name: app.name, uri: app.uri },
  queried: true,
  scope: 'project',
  type: 'composer',
};

const removing = (): PlannedStep => {
  const step = planRemoveSource({
    id: 'acme',
    projects: [app],
    projectUri: app.uri,
    sources: [row],
  }).steps[0];

  assert.ok(step);
  return step;
};

describe('checkSourceExpectation', () => {
  it('is silent when the repository is declared with the address chosen, named in a list or keyed in a map', () => {
    for (const value of [
      [{ name: 'acme', ...composer(ADDRESS) }],
      { acme: composer(ADDRESS) },
      { acme: composer(ADDRESS), other: { type: 'vcs', url: 'https://x.test/y.git' } },
    ]) {
      assert.deepEqual(checkSourceExpectation(adding(), declarations(value)), []);
    }
  });

  it('says when the repository is not declared afterwards', () => {
    for (const value of [[], [composer(ADDRESS)], { other: composer(ADDRESS) }]) {
      assert.deepEqual(checkSourceExpectation(adding(), declarations(value)), [
        'acme is not declared in app after the change.',
      ]);
    }
  });

  it('says when it is declared as another type, or with another address, without repeating either', () => {
    assert.deepEqual(
      checkSourceExpectation(adding(), declarations({ acme: { type: 'vcs', url: ADDRESS } })),
      ['acme is declared in app as a vcs repository, not a composer one.'],
    );
    assert.deepEqual(
      checkSourceExpectation(
        adding(`${ADDRESS}?key=${PLANTED}`),
        declarations({ acme: composer(`https://elsewhere.test/${PLANTED}`) }),
      ),
      ['Composer wrote a different address for acme in app than the one chosen.'],
    );
  });

  it('says when the address it wrote cannot be read back as one a lookup would ask', () => {
    assert.deepEqual(
      checkSourceExpectation(
        adding(),
        declarations({ acme: composer(`https://deploy:${PLANTED}@repo.acme.test/`) }),
      ),
      ['Composer wrote a different address for acme in app than the one chosen.'],
    );
  });

  it('is silent when a removed repository is gone, and says when it is still declared', () => {
    assert.deepEqual(checkSourceExpectation(removing(), declarations([])), []);
    assert.deepEqual(
      checkSourceExpectation(removing(), declarations([composer(ADDRESS)])),
      [],
      'an entry with no id is not the one removed',
    );

    for (const value of [[{ name: 'acme', ...composer(ADDRESS) }], { acme: composer(ADDRESS) }]) {
      assert.deepEqual(checkSourceExpectation(removing(), declarations(value)), [
        'acme is still declared in app.',
      ]);
    }
  });

  it('says when the project could not be read again', () => {
    for (const step of [adding(), removing()]) {
      assert.deepEqual(checkSourceExpectation(step, new Map()), [
        'app could not be read again after the change.',
      ]);
    }
  });
});

/** What an outcome tells anyone: the step it ran is the host's own and holds the address chosen. */
const toldOf = (outcomes: readonly { differences: unknown; failure?: unknown }[]): string =>
  JSON.stringify(outcomes.map(({ differences, failure }) => ({ differences, failure })));

describe('running a repository step', () => {
  function harness(options: {
    readonly after?: ReadonlyMap<string, readonly RepositoryDirective[]>;
    readonly result?: CommandResult;
  }): {
    readonly logged: string[];
    readonly ports: Parameters<typeof runPlan>[1];
    readonly reads: string[];
    readonly seen: { invocation: Invocation; cwd: string }[];
  } {
    const logged: string[] = [];
    const reads: string[] = [];
    const seen: { invocation: Invocation; cwd: string }[] = [];
    const run: CommandRunner = (invocation, cwd) => {
      seen.push({ cwd, invocation });
      return Promise.resolve(options.result ?? { code: 0, output: '' });
    };

    return {
      logged,
      ports: {
        directoryOf: (project) => `/ws/${project.name}`,
        executable: '/opt/composer',
        log: (text) => logged.push(text),
        readProjects: () => {
          reads.push('projects');
          return Promise.resolve([app]);
        },
        readRepositories: () => {
          reads.push('repositories');
          return Promise.resolve(options.after ?? new Map());
        },
        run,
      },
      reads,
      seen,
    };
  }

  it('runs composer config in the project’s folder, then reads what the manifests declare and nothing else', async () => {
    const { ports, reads, seen } = harness({
      after: declarations([{ name: 'acme', ...composer(ADDRESS) }]),
    });

    const { results: outcomes } = await runPlan({ skipped: [], steps: [adding()] }, ports);

    assert.deepEqual(seen, [
      {
        cwd: '/ws/app',
        invocation: {
          args: [
            'config',
            '--no-interaction',
            '--no-ansi',
            'repositories.acme',
            'composer',
            ADDRESS,
          ],
          command: '/opt/composer',
        },
      },
    ]);
    assert.deepEqual(reads, ['repositories']);
    assert.deepEqual(outcomes[0]?.differences, []);
    assert.equal(outcomes[0]?.failure, undefined);
  });

  it('judges a removal by what is declared afterwards, and reports it like any other change', async () => {
    const gone = harness({ after: declarations([]) });
    const stayed = harness({ after: declarations({ acme: composer(ADDRESS) }) });

    const { results: done } = await runPlan({ skipped: [], steps: [removing()] }, gone.ports);
    const { results: notDone } = await runPlan({ skipped: [], steps: [removing()] }, stayed.ports);

    assert.deepEqual(gone.seen[0]?.invocation.args, [
      'config',
      '--no-interaction',
      '--no-ansi',
      '--unset',
      'repositories.acme',
    ]);
    assert.equal(reportRun('Removing acme', done, []).level, 'information');
    assert.match(reportRun('Removing acme', done, []).message, /^Removing acme finished\. /u);
    assert.deepEqual(reportRun('Removing acme', notDone, []), {
      level: 'warning',
      message:
        'Removing acme finished, but the result is not what was chosen. acme is still declared in app.',
    });
  });

  describe('removing a repository Composer will not remove by name', () => {
    const named = (): Record<string, unknown>[] => [{ name: 'acme', ...composer(ADDRESS) }];
    const unsetBy = (place: string): string[] => [
      'config',
      '--no-interaction',
      '--no-ansi',
      '--unset',
      `repositories.${place}`,
    ];

    /**
     * A Composer that answers each command as `answers` says, with the declarations read in turn: the
     * section before the first command, then after it, then once more to find the entry's place, then
     * after the second command. A read that is a function throws what it throws.
     */
    function sequence(
      states: readonly unknown[],
      answers: readonly CommandResult[] = [],
    ): ReturnType<typeof harness> {
      const base = harness({ after: declarations(states[0]) });
      let reads = 0;
      let runs = 0;
      const run: CommandRunner = (invocation, cwd) => {
        base.seen.push({ cwd, invocation });
        return Promise.resolve(answers[runs++] ?? { code: 0, output: '' });
      };

      return {
        ...base,
        ports: {
          ...base.ports,
          readRepositories: () => {
            base.reads.push('repositories');
            const state = states[Math.min(reads++, states.length - 1)];

            return typeof state === 'function'
              ? Promise.reject(new Error((state as () => string)()))
              : Promise.resolve(declarations(state));
          },
          run,
        },
      };
    }

    const stubborn = (answers: readonly CommandResult[] = []): ReturnType<typeof harness> =>
      sequence([named(), named(), named(), []], answers);

    it('asks by place when Composer succeeded and left the entry where it was, and says how it was left', async () => {
      const { ports, seen } = stubborn();

      const { results } = await runPlan({ skipped: [], steps: [removing()] }, ports);

      assert.deepEqual(
        seen.map((call) => call.invocation.args),
        [unsetBy('acme'), unsetBy('0')],
      );
      assert.deepEqual(results[0]?.differences, []);
      assert.equal(results[0]?.failure, undefined);
      assert.match(
        reportRun('Removing acme', results, []).message,
        /Composer rewrote repositories in app with each entry under its position.* Composer 2\.9 and later/u,
      );
    });

    it('asks by the entry’s own place, whatever it is: the middle of a list, a sparse number', async () => {
      const list = [
        { name: 'first', ...composer('https://one.test/') },
        { name: 'acme', ...composer(ADDRESS) },
        { name: 'last', ...composer('https://three.test/') },
      ];
      const keyed = {
        '0': { name: 'first', ...composer('https://one.test/') },
        '7': { name: 'acme', ...composer(ADDRESS) },
      };

      for (const [state, place] of [
        [list, '1'],
        [keyed, '7'],
      ] as const) {
        const { ports, seen } = sequence([state, state, state, []]);

        await runPlan({ skipped: [], steps: [removing()] }, ports);

        assert.deepEqual(seen[1]?.invocation.args, unsetBy(place));
      }
    });

    it('does not ask again when the first removal worked, and says nothing about a rewrite', async () => {
      const gone = harness({ after: declarations([]) });

      const { results } = await runPlan({ skipped: [], steps: [removing()] }, gone.ports);

      assert.equal(gone.seen.length, 1);
      assert.doesNotMatch(reportRun('Removing acme', results, []).message, /rewrote/u);
    });

    it('does not ask by place for an entry that has no place, as a map entry has none', async () => {
      const stayed = harness({ after: declarations({ acme: composer(ADDRESS) }) });

      const { results } = await runPlan({ skipped: [], steps: [removing()] }, stayed.ports);

      assert.equal(stayed.seen.length, 1);
      assert.deepEqual(results[0]?.differences, ['acme is still declared in app.']);
    });

    it('does not ask when the first command changed anything, which a second would compound', async () => {
      // Composer deleted the `acme: false` directive and left the entry named acme under a number.
      const before = { '0': { name: 'acme', ...composer(ADDRESS) }, acme: false };
      const after = { '0': { name: 'acme', ...composer(ADDRESS) } };
      const { ports, seen } = sequence([before, after, after, []]);

      const { results } = await runPlan({ skipped: [], steps: [removing()] }, ports);

      assert.equal(seen.length, 1);
      assert.deepEqual(results[0]?.differences, ['acme is still declared in app.']);
      assert.doesNotMatch(reportRun('Removing acme', results, []).message, /rewrote/u);
    });

    it('does not ask when what was declared before could not be read, since a no-op cannot be shown', async () => {
      const { ports, seen } = sequence([() => 'unreadable', named(), named(), []]);

      const { results } = await runPlan({ skipped: [], steps: [removing()] }, ports);

      assert.equal(seen.length, 1);
      assert.deepEqual(results[0]?.differences, ['acme is still declared in app.']);
    });

    it('does not ask when the place cannot be read, and keeps the first result', async () => {
      const { ports, seen } = sequence([named(), named(), () => 'unreadable', []]);

      const { results } = await runPlan({ skipped: [], steps: [removing()] }, ports);

      assert.equal(seen.length, 1);
      assert.deepEqual(results[0]?.differences, ['acme is still declared in app.']);
    });

    it('says it is still declared when asking by place changed nothing either', async () => {
      const { ports, seen } = sequence([named(), named(), named(), named()]);

      const { results } = await runPlan({ skipped: [], steps: [removing()] }, ports);

      assert.equal(seen.length, 2);
      assert.deepEqual(results[0]?.differences, ['acme is still declared in app.']);
      assert.equal(results[0]?.failure, undefined);
    });

    it('shows what Composer refused when asking by place failed', async () => {
      const { ports, seen } = stubborn([
        { code: 0, output: '' },
        { code: 1, output: 'repositories[2].type : The property type is required' },
      ]);

      const { results } = await runPlan({ skipped: [], steps: [removing()] }, ports);

      assert.equal(seen.length, 2);
      assert.equal(results[0]?.failure?.code, 1);
      assert.match(results[0]?.failure?.summary ?? '', /The property type is required/u);
    });

    it('asks by place at most once, and never on an add', async () => {
      const stayed = harness({ after: declarations(named()) });

      await runPlan({ skipped: [], steps: [removing()] }, stayed.ports);
      assert.equal(stayed.seen.length, 2);

      const added = harness({ after: declarations([]) });
      await runPlan({ skipped: [], steps: [adding()] }, added.ports);
      assert.equal(added.seen.length, 1);
    });
  });

  it('says a project with a lock now has one that is out of date, and a project without one has nothing to say', async () => {
    const unlocked = projectOf('lib', [], { hasLock: false });
    const ports = harness({ after: declarations({ acme: composer(ADDRESS) }, unlocked) }).ports;
    const step = planAddSource({
      address: ADDRESS,
      id: 'acme',
      projects: [unlocked],
      projectUri: unlocked.uri,
      sources: [],
    }).steps[0];
    assert.ok(step);

    const { results: withLock } = await runPlan(
      { skipped: [], steps: [adding()] },
      harness({ after: declarations({ acme: composer(ADDRESS) }) }).ports,
    );
    const { results: withoutLock } = await runPlan({ skipped: [], steps: [step] }, ports);

    assert.deepEqual(reportRun('Adding acme', withLock, []), {
      level: 'information',
      message:
        'Adding acme finished. composer.lock in app is now out of date, because Composer hashes the repositories into it, and Composer warns until you run composer update --lock there. That needs every repository to be reachable.',
    });
    assert.deepEqual(reportRun('Adding acme', withoutLock, []), {
      level: 'information',
      message: 'Adding acme finished.',
    });
  });

  it('says Composer will refuse an http address that was added, without repeating it', async () => {
    const local = 'http://127.0.0.1:8080/';
    const step = adding(local);
    const ports = harness({ after: declarations({ acme: composer(local) }) }).ports;

    const { results: outcomes } = await runPlan({ skipped: [], steps: [step] }, ports);
    const { message } = reportRun('Adding acme', outcomes, []);

    assert.match(message, /Composer refuses an http address, even to this machine/u);
    assert.equal(message.includes('8080'), false);
    assert.doesNotMatch(
      reportRun(
        'Adding acme',
        (
          await runPlan(
            { skipped: [], steps: [adding()] },
            harness({ after: declarations({ acme: composer(ADDRESS) }) }).ports,
          )
        ).results,
        [],
      ).message,
      /refuses an http/u,
    );
  });

  it('reports a read-back that failed rather than assuming the result', async () => {
    const { ports } = harness({});

    const { results: outcomes } = await runPlan(
      { skipped: [], steps: [adding()] },
      { ...ports, readRepositories: () => Promise.reject(new Error('disk gone')) },
    );

    assert.deepEqual(outcomes[0]?.differences, [
      'app could not be read again after the change: disk gone',
    ]);
  });

  it('does not repeat the address in the log, in what Composer printed, or in what is said of a failure', async () => {
    const address = `${ADDRESS}?key=${PLANTED}`;
    const printed = `Could not open ${address} because of ${address}`;
    const { logged, ports } = harness({ result: { code: 1, output: printed } });

    const { results: outcomes } = await runPlan({ skipped: [], steps: [adding(address)] }, ports);
    const report = reportRun('Adding acme', outcomes, []);

    assert.ok(logged.some((line) => line.startsWith('app: composer config ')));
    assert.ok(logged.some((line) => line.endsWith('repositories.acme composer <address>')));
    assert.equal(logged.join('\n').includes(PLANTED), false);
    assert.equal(toldOf(outcomes).includes(PLANTED), false);
    assert.equal(report.message.includes(PLANTED), false);
    assert.match(
      report.message,
      /Adding acme failed in app \(exit code 1\)\. Could not open <address>/u,
    );
  });

  it('does not run a repository change whose id or address it will not build, and says why without the address', async () => {
    const { ports, seen } = harness({});
    const hostile: PlannedStep[] = [
      {
        ...adding(),
        change: {
          address: `https://deploy:${PLANTED}@repo.acme.test/`,
          id: 'acme',
          type: 'addRepository',
        },
      },
      { ...adding(), change: { address: ADDRESS, id: '--unset', type: 'addRepository' } },
      { ...removing(), change: { id: 'a b', type: 'removeRepository' } },
    ];

    const { results: outcomes } = await runPlan({ skipped: [], steps: hostile }, ports);

    assert.deepEqual(seen, []);
    assert.match(outcomes[0]?.failure?.summary ?? '', /^The address was not used: /u);
    assert.match(outcomes[1]?.failure?.summary ?? '', /not a valid repository id/u);
    assert.match(outcomes[2]?.failure?.summary ?? '', /not a valid repository id/u);
    assert.equal(toldOf(outcomes).includes(PLANTED), false);
  });
});
