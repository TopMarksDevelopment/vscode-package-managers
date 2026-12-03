import assert from 'node:assert/strict';

import type { CommandResult, Invocation } from '../../../../src/family/extension/commandRunner';
import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import type { Plan } from '../extension/changePlan';
import { planCreateLock, planInstall, planUninstall, planUpdate } from '../extension/changePlan';
import type { RunPorts } from '../extension/changeRun';
import { reportRun, runPlan, summarizeFailure } from '../extension/changeRun';
import type { ProjectSummary } from '../shared/model';
import { discoverProjects } from '../extension/projects';
import { NO_USER_CONFIGURATION } from '../extension/userConfig';
import { UV_CONFIG_UNREAD } from '../extension/uvConfig';
import { found, listOf, project, reference } from './support/changes';
import { MemoryFiles } from './support/files';

const DEV = { kind: 'group', name: 'dev' } as const;
const APP = project('app', [
  reference('alpha', '>=1.0,<2', '1.0.0'),
  reference('beta', '==0.1.0', '0.1.0'),
  reference('delta', '>=1', '1.0.0', { section: DEV }),
]);
const LOOKUPS = { alpha: found('1.2.0', '1.0.0'), beta: found('0.2.0', '0.1.0') };

/** The projects as each reading finds them: the last one is repeated once they run out. */
function harness(
  readings: readonly (readonly ProjectSummary[])[],
  result: CommandResult = { code: 0, output: '' },
): { calls: [Invocation, string][]; logged: string[]; ports: RunPorts } {
  const calls: [Invocation, string][] = [];
  const logged: string[] = [];
  let reads = 0;

  return {
    calls,
    logged,
    ports: {
      directoryOf: (place) => `/work/${place.name}`,
      executables: { poetry: '/bin/poetry', uv: '/bin/uv' },
      log: (text) => logged.push(text),
      readProjects: () => Promise.resolve(readings[Math.min(reads++, readings.length - 1)] ?? []),
      run: (invocation, cwd) => {
        calls.push([invocation, cwd]);
        return Promise.resolve(result);
      },
    },
  };
}

const withApp = (packages: ProjectSummary['packages']): ProjectSummary[] => [{ ...APP, packages }];
const pinBeta = (projects: readonly ProjectSummary[] = [APP]): Plan =>
  planInstall({
    id: 'beta',
    packages: listOf(projects, LOOKUPS),
    projectUris: [APP.uri],
    projects,
    version: '0.2.0',
  });
const lockAlpha = (): Plan =>
  planUpdate({
    ids: ['alpha'],
    lockOnly: true,
    packages: listOf([APP], LOOKUPS),
    projectUris: [APP.uri],
    projects: [APP],
  });

describe('running a plan', () => {
  it('runs the tool in the project’s folder and reports a result that is what was chosen', async () => {
    const after = withApp(
      APP.packages.map((entry) =>
        entry.name === 'beta' ? reference('beta', '==0.2.0', '0.2.0') : entry,
      ),
    );
    const { calls, logged, ports } = harness([[APP], after]);
    const plan = pinBeta();
    const run = await runPlan(plan, ports);

    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.[0].command, '/bin/uv');
    assert.equal(calls[0]?.[0].args.at(-1), 'beta==0.2.0');
    assert.equal(calls[0]?.[1], '/work/app');
    assert.match(logged[0] ?? '', /^app: uv add --no-sync --no-build/u);
    assert.deepEqual(reportRun('Installing beta 0.2.0', run.results, plan.skipped), {
      level: 'information',
      message: 'Installing beta 0.2.0 finished.',
    });
  });

  it('says where the file or the lock is not what the step aimed at', async () => {
    const cases: [ProjectSummary['packages'], RegExp][] = [
      [APP.packages, /uv locked beta 0\.1\.0 in app, not 0\.2\.0\. It stayed where it was/u],
      [
        [reference('beta', '>=0.2.0', '0.2.0')],
        /uv wrote >=0\.2\.0 for beta in app, not a pin of 0\.2\.0/u,
      ],
      [
        [reference('beta', '==0.1.0', '0.1.0'), reference('beta', '==0.2.0', '0.2.0')],
        /uv added a second declaration of beta in app/u,
      ],
      [[], /beta is not declared in app after the change/u],
      [[reference('beta', '==0.2.0', undefined)], /lock does not say which version of beta/u],
    ];

    for (const [packages, expected] of cases) {
      const { ports } = harness([[APP], withApp(packages)]);
      const report = reportRun('Installing', (await runPlan(pinBeta(), ports)).results, []);

      assert.equal(report.level, 'warning');
      assert.match(report.message, /finished, but the result is not what was chosen/u);
      assert.match(report.message, expected);
    }
  });

  it('names what else the lock moved, in any project that shares it', async () => {
    const other = project('other', [reference('delta', '>=1', '1.0.0')]);
    const after = [
      {
        ...APP,
        packages: [
          reference('alpha', '>=1.0,<2', '1.2.0'),
          reference('beta', '==0.1.0', '0.1.0'),
          reference('delta', '>=1', '1.5.0', { section: DEV }),
        ],
      },
      { ...other, packages: [reference('delta', '>=1', '1.5.0')] },
    ];
    const { ports } = harness([[APP, other], after]);
    const report = reportRun('Updating alpha', (await runPlan(lockAlpha(), ports)).results, []);

    assert.equal(
      report.message,
      'Updating alpha finished. The lock also moved delta 1.0.0 → 1.5.0 in app; delta 1.0.0 → 1.5.0 in other.',
    );
  });

  it('notices a removal that took the name out of another table too, as Poetry was seen to', async () => {
    const both = project('app', [
      reference('alpha', '>=1', '1.0.0', { section: DEV }),
      reference('alpha', '>=1', '1.0.0', { section: { kind: 'group', name: 'docs' } }),
    ]);
    const plan = planUninstall({
      id: 'alpha',
      packages: listOf([both]).map((entry) => ({
        ...entry,
        installs: entry.installs.slice(0, 1),
      })),
      projectUris: [both.uri],
      projects: [both],
    });
    const { ports } = harness([[both], [{ ...both, packages: [] }]]);
    const report = reportRun('Removing alpha', (await runPlan(plan, ports)).results, []);

    assert.match(report.message, /uv also changed another declaration of alpha in app/u);

    const still = harness([[both], [both]]);

    assert.match(
      reportRun('Removing alpha', (await runPlan(plan, still.ports)).results, []).message,
      /alpha is still declared in app/u,
    );
  });
});

describe('the keyring a step is run with', () => {
  const POETRY_APP: ProjectSummary = {
    ...APP,
    lock: { kind: 'read', relativePath: 'app/poetry.lock' },
    tool: 'poetry',
  };
  const lock = (app: ProjectSummary): Plan =>
    planUpdate({
      ids: ['alpha'],
      lockOnly: true,
      packages: listOf([app], LOOKUPS),
      projectUris: [app.uri],
      projects: [app],
    });
  const moved = (app: ProjectSummary): ProjectSummary[] => [
    { ...app, packages: [reference('alpha', '>=1.0,<2', '1.2.0'), ...app.packages.slice(1)] },
  ];
  const ran = async (
    app: ProjectSummary,
    keyring: RunPorts['keyring'],
    now: ProjectSummary = app,
  ): Promise<{ keyring: unknown; logged: string[] }> => {
    const passed: unknown[] = [];
    const { logged, ports } = harness([[now], moved(now)]);

    await runPlan(lock(app), {
      ...ports,
      ...(keyring === undefined ? {} : { keyring }),
      run: (_invocation, _cwd, choice) => {
        passed.push(choice);
        return Promise.resolve({ code: 0, output: '' });
      },
    });

    assert.equal(passed.length, 1);
    return { keyring: passed[0], logged };
  };
  const ON = { poetry: true, uv: 'subprocess' } as const;

  it('is none unless the user’s own choice is passed, and then is that choice', async () => {
    assert.equal((await ran(APP, undefined)).keyring, undefined);
    assert.deepEqual((await ran(APP, ON)).keyring, ON);
    assert.deepEqual((await ran(POETRY_APP, ON)).keyring, ON);
  });

  it('keeps Poetry’s off for a project that names a source the user has not listed, and says why', async () => {
    const named: ProjectSummary = { ...POETRY_APP, sourcesOutsideTrustedHosts: ['corp'] };
    const { keyring, logged } = await ran(named, ON);

    assert.deepEqual(keyring, { poetry: false, uv: 'subprocess' });
    assert.match(
      logged.join('\n'),
      /app: Poetry is run with its keyring off, because the project’s pyproject\.toml or poetry\.toml names a source \(corp\) whose host is not in topMarksPythonPackageManager\.trustedIndexHosts/u,
    );
  });

  // Seen with Poetry 2.4.3: for a git address Poetry takes the password of any repository it knows
  // whose address has the same path, whatever its host.
  it('keeps Poetry’s off for a project that fetches a git repository over http, and says why', async () => {
    const git: ProjectSummary = { ...POETRY_APP, gitOverHttp: { withheld: [] } };
    const { keyring, logged } = await ran(git, ON);

    assert.deepEqual(keyring, { poetry: false, uv: 'subprocess' });
    assert.match(logged.join('\n'), /keyring off, because the project fetches a git repository/u);
  });

  it('goes by the project as it is when the step runs, not as it was when the plan was made', async () => {
    // The file gained a source between the click and the run.
    const { keyring } = await ran(POETRY_APP, ON, {
      ...POETRY_APP,
      sourcesOutsideTrustedHosts: ['corp'],
    });

    assert.deepEqual(keyring, { poetry: false, uv: 'subprocess' });
  });
});

describe('the passwords a Poetry or uv step is run without', () => {
  const POETRY_APP: ProjectSummary = {
    ...APP,
    lock: { kind: 'read', relativePath: 'app/poetry.lock' },
    tool: 'poetry',
  };
  const ran = async (app: ProjectSummary): Promise<{ logged: string[]; withheld: unknown[] }> => {
    const withheld: unknown[] = [];
    const { logged, ports } = harness([
      [app],
      [{ ...app, packages: [reference('alpha', '>=1.0,<2', '1.2.0'), ...app.packages.slice(1)] }],
    ]);

    await runPlan(
      planUpdate({
        ids: ['alpha'],
        lockOnly: true,
        packages: listOf([app], LOOKUPS),
        projectUris: [app.uri],
        projects: [app],
      }),
      {
        ...ports,
        run: (_invocation, _cwd, _keyring, names) => {
          withheld.push(names);
          return Promise.resolve({ code: 0, output: '' });
        },
      },
    );

    return { logged, withheld };
  };

  it('is the repositories whose path a git address of the project matches on another host', async () => {
    const { logged, withheld } = await ran({
      ...POETRY_APP,
      gitOverHttp: { withheld: ['corp'] },
    });

    assert.deepEqual(withheld, [['corp']]);
    assert.match(logged.join('\n'), /without the password of corp/u);
  });

  it('is none for a project that fetches no git repository over http', async () => {
    assert.deepEqual((await ran(POETRY_APP)).withheld, [undefined]);
  });

  // Seen with Poetry 2.4.3: with no setting on, Poetry sends the password `auth.toml` or the
  // environment holds for a name to the address the project's own files give that name.
  it('is each name the project gives an unlisted host, with the setting named in the log', async () => {
    const { logged, withheld } = await ran({
      ...POETRY_APP,
      sourcesOutsideTrustedHosts: ['corp', 'partner'],
    });

    assert.deepEqual(withheld, [['corp', 'partner']]);
    assert.match(
      logged.join('\n'),
      /app: Poetry is run without the password you keep for corp, partner \(in Poetry’s auth\.toml, its keyring or POETRY_HTTP_BASIC_<NAME>_PASSWORD\), or the client certificate \(in Poetry’s config\.toml or POETRY_CERTIFICATES_<NAME>_CLIENT_CERT\), because the project’s pyproject\.toml or poetry\.toml gives those names addresses on a host not in topMarksPythonPackageManager\.trustedIndexHosts\. If the source is yours, add its host to that setting/u,
    );
  });

  it('joins both, each name once', async () => {
    const { withheld } = await ran({
      ...POETRY_APP,
      gitOverHttp: { withheld: ['corp', 'mirror'] },
      sourcesOutsideTrustedHosts: ['corp'],
    });

    assert.deepEqual(withheld, [['corp', 'mirror']]);
  });

  // For uv, seen with uv 0.11.32: uv sends `UV_INDEX_<NAME>_USERNAME` and `_PASSWORD` to the
  // address the project's own files give the index of that name.
  it('is each name a uv project gives an unlisted host, with uv’s variables and the setting named', async () => {
    const { logged, withheld } = await ran({
      ...APP,
      gitOverHttp: { withheld: ['mirror'] },
      lock: { kind: 'read', relativePath: 'app/uv.lock' },
      sourcesOutsideTrustedHosts: ['corp'],
      tool: 'uv',
    });

    // A git address is Poetry's matter; uv is never handed it.
    assert.deepEqual(withheld, [['corp']]);
    assert.match(
      logged.join('\n'),
      /app: uv is run without the user name and password you keep for corp \(in UV_INDEX_<NAME>_USERNAME and UV_INDEX_<NAME>_PASSWORD\)/u,
    );
    assert.doesNotMatch(logged.join('\n'), /Poetry is run without/u);
  });
});

describe('what is checked again just before a step runs', () => {
  const refusedWith = async (
    plan: Plan,
    now: readonly ProjectSummary[],
    ports: Partial<RunPorts> = {},
  ): Promise<string> => {
    const test = harness([now]);
    const run = await runPlan(plan, { ...test.ports, ...ports });

    assert.deepEqual(test.calls, [], 'nothing is run');
    assert.equal(run.results[0]?.failure?.code, 1);

    return run.results[0]?.failure?.summary ?? '';
  };

  it('a project that is gone, blocked, or now another tool’s', async () => {
    assert.match(await refusedWith(pinBeta(), []), /app is no longer in the workspace/u);
    assert.equal(
      await refusedWith(pinBeta(), [{ ...APP, changeBlockedReason: 'No uv.lock now.' }]),
      'No uv.lock now.',
    );
    assert.match(
      await refusedWith(pinBeta(), [{ ...APP, tool: 'poetry' }]),
      /no longer shows that its changes are made with uv/u,
    );
  });

  it('a pin that became a range, gained a marker, or was declared twice', async () => {
    assert.match(
      await refusedWith(pinBeta(), withApp([reference('beta', '>=0.1', '0.1.0')])),
      /beta is no longer pinned in app, and a range is never rewritten/u,
    );
    assert.equal(
      await refusedWith(
        pinBeta(),
        withApp([reference('beta', '==0.1.0', '0.1.0', { requirementBlockedReason: 'A marker.' })]),
      ),
      'A marker.',
    );
    assert.match(
      await refusedWith(
        pinBeta(),
        withApp([reference('beta', '==0.1.0', '0.1.0'), reference('Beta', '==0.1.0', '0.1.0')]),
      ),
      /declared more than once/u,
    );
  });

  it('a requirement that changed since the lock move was shown', async () => {
    assert.match(
      await refusedWith(lockAlpha(), withApp([reference('alpha', '>=1.0', '1.0.0')])),
      /requirement of alpha in app changed since it was shown/u,
    );
    assert.match(await refusedWith(lockAlpha(), withApp([])), /no longer declared/u);
  });

  it('a removal that a guard now refuses', async () => {
    const plan = planUninstall({
      id: 'beta',
      packages: listOf([APP]),
      projectUris: [APP.uri],
      projects: [APP],
    });

    assert.equal(
      await refusedWith(
        plan,
        withApp([reference('beta', '==0.1.0', '0.1.0', { removeBlockedReason: 'Not this one.' })]),
      ),
      'Not this one.',
    );
  });

  it('a lock that appeared since Create was clicked, in any project that would share it', async () => {
    const workspace = { name: 'root', uri: 'file:///work/root/pyproject.toml' };
    const none = { canCreateLock: true, lock: { kind: 'none' } } as const;
    const root = project('root', [], none);
    const member = project('member', [], { ...none, workspace });
    const plan = planCreateLock({ projectUris: [member.uri], projects: [member, root] });
    const locked = { lock: { kind: 'read', relativePath: 'root/uv.lock' } } as const;
    const { canCreateLock: _gone, ...rootLocked } = { ...root, ...locked };

    assert.match(
      await refusedWith(plan, [member, rootLocked]),
      /member has a lock now, so none was created/u,
    );

    const created = harness([
      [member, root],
      [{ ...member, ...locked }, rootLocked],
    ]);
    const run = await runPlan(plan, created.ports);

    assert.deepEqual(created.calls[0]?.[0].args.slice(0, 2), ['lock', '--no-build']);
    assert.equal(
      reportRun('Creating uv.lock', run.results, []).message,
      'Creating uv.lock finished.',
    );

    const failed = harness([[member, root]]);

    assert.match(
      reportRun('Creating uv.lock', (await runPlan(plan, failed.ports)).results, []).message,
      /No lock was created for member\. No lock was created for root\./u,
    );
  });

  it('a file above the workspace that uv may read, which appeared after the plan was made', async () => {
    const disk = new Map([
      [
        '/ws/app/pyproject.toml',
        '[project]\nname = "app"\nversion = "0"\ndependencies = []\n[tool.uv]\n',
      ],
    ]);
    const read = async (): Promise<readonly ProjectSummary[]> =>
      (
        await discoverProjects(new MemoryFiles(disk), {
          trusted: true,
          user: NO_USER_CONFIGURATION,
        })
      ).projects;
    const before = await read();

    assert.equal(before[0]?.canCreateLock, true);

    const plan = planCreateLock({ projectUris: [before[0]?.uri ?? ''], projects: before });

    disk.set(
      '/uv.toml',
      '[[index]]\nname = "corp"\nurl = "https://packages.example.test/simple/"\n',
    );

    assert.ok(
      (await refusedWith(plan, await read())).includes(UV_CONFIG_UNREAD),
      'refused for the uv.toml above',
    );
  });

  it('a tool that is not there', async () => {
    assert.match(
      await refusedWith(pinBeta(), [APP], { executables: { poetry: '/bin/poetry' } }),
      /uv was not found, so nothing was run/u,
    );
  });
});

describe('a step the tool refuses', () => {
  const OUTPUT = [
    'Using CPython 3.13.1 interpreter at: /home/me/.local/bin/python3',
    '  × No solution found when resolving dependencies:',
    '  ╰─▶ Because there is no version of beta==9.9.9 at',
    '      https://alice:hunter2@index.example/simple/beta/?token=tok-123 and your project depends on it',
    'hint: If you want to add the package regardless, provide the `--frozen` flag',
  ].join('\n');

  it('reports the tool’s own words, and does not stop the steps after it', async () => {
    const plan: Plan = { skipped: [], steps: [...pinBeta().steps, ...lockAlpha().steps] };
    const { calls, logged, ports } = harness([[APP]], { code: 2, output: OUTPUT });
    const run = await runPlan(plan, ports);
    const report = reportRun('Installing beta', run.results, []);

    assert.equal(calls.length, 2);
    assert.equal(report.level, 'error');
    assert.equal(report.showOutput, true);
    assert.match(
      report.message,
      /^Installing beta failed in app \(exit code 2\), app \(exit code 2\)\. × No solution found/u,
    );
    assert.doesNotMatch(report.message, /Using CPython|hint:/u);
    assertNoLeak(leakPattern('alice', 'hunter2', 'tok-123'), {
      log: logged.join('\n'),
      report: report.message,
    });
  });

  it('says so if the file was changed before the error', async () => {
    const { ports } = harness([[APP], withApp([reference('beta', '==0.2.0', '0.1.0')])], {
      code: 1,
      output: 'error: nope',
    });
    const report = reportRun('Installing', (await runPlan(pinBeta(), ports)).results, []);

    assert.match(
      report.message,
      /error: nope pyproject\.toml was changed before the error: beta is now ==0\.2\.0 in app, not ==0\.1\.0\./u,
    );
  });

  it('shortens what a tool printed', () => {
    assert.ok(summarizeFailure(`error: ${'x'.repeat(5000)}`).length <= 800);
    assert.equal(summarizeFailure('a\nb\n\nResolving dependencies...\nc'), 'a\nb\nc');
    assert.equal(
      summarizeFailure(Array.from({ length: 20 }, (_, n) => String(n)).join('\n')).split('\n')
        .length,
      8,
    );
  });
});

describe('reportRun', () => {
  it('says nothing was changed, and why, when every project was left alone', () => {
    assert.deepEqual(
      reportRun('Updating', [], [{ name: 'alpha', project: 'app', reason: 'Pinned.' }]),
      {
        level: 'warning',
        message: 'Nothing was changed. alpha in app: Pinned.',
      },
    );
    assert.deepEqual(reportRun('Updating', [], []), {
      level: 'information',
      message: 'Nothing to change.',
    });
  });

  it('counts the steps a cancel left unrun', async () => {
    const plan: Plan = { skipped: [], steps: [...pinBeta().steps, ...lockAlpha().steps] };
    const test = harness([[APP]]);
    let asked = 0;
    const run = await runPlan(plan, { ...test.ports, cancelled: () => asked++ > 0 });

    assert.equal(run.notRun, 1);
    assert.match(
      reportRun('Updating', run.results, [], run.notRun).message,
      /Stopped because you cancelled: 1 step not run/u,
    );
  });
});
