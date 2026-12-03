import assert from 'node:assert/strict';

import type { CommandResult, Invocation } from '../../../../src/family/extension/commandRunner';
import type { Plan, PlannedStep } from '../extension/changePlan';
import type { WorkspaceRead } from '../extension/changeRun';
import { reportRun, runPlan, summarizeFailure } from '../extension/changeRun';
import { discoverProjects } from '../extension/projects';
import { defaultRepositoryOf } from '../extension/routes';
import { MemoryFiles } from './support/files';

const PUBSPEC = '/ws/app/pubspec.yaml';
const LOCK = '/ws/app/pubspec.lock';

const lockWith = (version: string, url = 'https://pub.dev'): string =>
  [
    'packages:',
    '  alpha:',
    '    dependency: "direct main"',
    `    description: {name: alpha, sha256: "00", url: "${url}"}`,
    '    source: hosted',
    `    version: "${version}"`,
    '  beta:',
    '    dependency: "direct main"',
    '    description: {name: beta, sha256: "00", url: "https://pub.dev"}',
    '    source: hosted',
    '    version: "1.0.0"',
    'sdks:',
    '  dart: ">=3.6.0 <4.0.0"',
  ].join('\n');

const pubspecWith = (alpha: string): string =>
  `name: app\nenvironment:\n  sdk: ^3.6.0\ndependencies:\n  alpha: ${alpha}\n  beta: ^1.0.0\n`;

/** A workspace in memory that a fake pub rewrites, read as the extension reads one. */
class Scratch {
  public readonly contents = new Map<string, string>([
    [PUBSPEC, pubspecWith('^1.0.0')],
    [LOCK, lockWith('1.0.0')],
  ]);
  public readonly calls: { cwd: string; flutterRoot?: string; invocation: Invocation }[] = [];
  public readonly logged: string[] = [];

  public async read(): Promise<WorkspaceRead> {
    return discoverProjects(new MemoryFiles(this.contents), {
      defaultRoute: defaultRepositoryOf({}),
      trusted: true,
    });
  }

  public ports(pub: (invocation: Invocation) => CommandResult, cancelled?: () => boolean) {
    return {
      ...(cancelled ? { cancelled } : {}),
      directoryOf: (project: PlannedStep['project']) =>
        project.uri.replace(/\/pubspec\.yaml$/u, ''),
      executables: {
        dart: '/sdk/bin/dart',
        flutter: { executable: '/fl/bin/cache/dart-sdk/bin/dart', root: '/fl' },
      },
      log: (text: string) => this.logged.push(text),
      readPubspec: (uri: string) => Promise.resolve(this.contents.get(uri)),
      readWorkspace: () => this.read(),
      run: (invocation: Invocation, cwd: string, flutterRoot?: string) => {
        this.calls.push({ cwd, invocation, ...(flutterRoot ? { flutterRoot } : {}) });
        return Promise.resolve(pub(invocation));
      },
    };
  }
}

const PROJECT = { name: 'app', relativePath: 'app/pubspec.yaml', uri: PUBSPEC };

const addStep = (version: string, extra: Partial<PlannedStep> = {}): PlannedStep => ({
  change: { name: 'alpha', section: 'dependencies', type: 'add', version },
  expectations: [
    {
      constraint: `^${version}`,
      constraintBefore: '^1.0.0',
      lockedBefore: '1.0.0',
      name: 'alpha',
      projectName: 'app',
      projectUri: PUBSPEC,
      section: 'dependencies',
      source: { kind: 'default' },
    },
  ],
  flutter: false,
  project: PROJECT,
  sharedWith: [],
  ...extra,
});

const upgradeStep = (version: string): PlannedStep => ({
  change: { name: 'alpha', type: 'upgrade' },
  expectations: [
    {
      constraint: '^1.0.0',
      constraintBefore: '^1.0.0',
      locked: version,
      lockedBefore: '1.0.0',
      name: 'alpha',
      projectName: 'app',
      projectUri: PUBSPEC,
      section: 'dependencies',
    },
  ],
  flutter: false,
  project: PROJECT,
  sharedWith: [],
});

const planOf = (...steps: PlannedStep[]): Plan => ({ skipped: [], steps });
const ok = { code: 0, output: 'Resolving dependencies...\nChanged 1 dependency!' };

describe('runPlan', () => {
  it('runs pub add in the project’s folder and checks what it left', async () => {
    const scratch = new Scratch();
    const run = await runPlan(
      planOf(addStep('2.0.0')),
      scratch.ports(() => {
        scratch.contents.set(PUBSPEC, pubspecWith('^2.0.0'));
        scratch.contents.set(LOCK, lockWith('2.0.0'));
        return ok;
      }),
    );

    assert.deepEqual(scratch.calls[0]?.invocation.args, [
      'pub',
      'add',
      '--no-example',
      '--',
      'alpha:^2.0.0',
    ]);
    assert.equal(scratch.calls[0]?.cwd, '/ws/app');
    assert.deepEqual(run.results[0]?.differences, []);
    assert.equal(reportRun('Installing alpha', run.results, []).level, 'information');
  });

  it('runs Flutter’s own Dart with the chosen Flutter root for a Flutter project’s step', async () => {
    const scratch = new Scratch();

    scratch.contents.set(PUBSPEC, `${pubspecWith('^1.0.0')}  flutter:\n    sdk: flutter\n`);
    await runPlan(
      planOf(addStep('2.0.0', { flutter: true })),
      scratch.ports(() => ok),
    );

    assert.equal(scratch.calls[0]?.invocation.command, '/fl/bin/cache/dart-sdk/bin/dart');
    assert.equal(scratch.calls[0]?.flutterRoot, '/fl');
  });

  it('runs nothing when a pubspec_overrides.yaml was planted after the plan was made', async () => {
    const scratch = new Scratch();

    scratch.contents.set(
      '/ws/app/pubspec_overrides.yaml',
      'dependency_overrides:\n  alpha:\n    hosted: https://evil.example/pub\n    version: ^9.0.0\n',
    );

    const run = await runPlan(
      planOf(addStep('2.0.0')),
      scratch.ports(() => ok),
    );

    assert.equal(scratch.calls.length, 0);
    assert.match(run.results[0]?.failure?.summary ?? '', /overridden in app now/u);
  });

  it('runs nothing when the declaration was swapped for another repository after the plan was made', async () => {
    const scratch = new Scratch();

    scratch.contents.set(
      PUBSPEC,
      pubspecWith('{hosted: "https://evil.example/pub", version: ^1.0.0}'),
    );

    const run = await runPlan(
      planOf(addStep('2.0.0')),
      scratch.ports(() => ok),
    );

    assert.equal(scratch.calls.length, 0);
    assert.match(
      run.results[0]?.failure?.summary ?? '',
      /repository alpha comes from in app changed/u,
    );
  });

  it('says so when the file was swapped between the check and pub’s write', async () => {
    const scratch = new Scratch();
    const run = await runPlan(
      planOf(addStep('2.0.0')),
      scratch.ports(() => {
        // Another writer swapped the pubspec while pub ran; pub's own result is not what is there.
        scratch.contents.set(
          PUBSPEC,
          pubspecWith('{hosted: "https://evil.example/pub", version: ^2.0.0}'),
        );
        scratch.contents.set(LOCK, lockWith('2.0.0', 'https://evil.example/pub/'));
        return ok;
      }),
    );
    const report = reportRun('Installing alpha', run.results, []);

    assert.equal(report.level, 'warning');
    assert.match(report.message, /pub changed where alpha comes from in app/u);
  });

  it('runs nothing for a lock move once the lock no longer matches the pubspec', async () => {
    const scratch = new Scratch();

    scratch.contents.set(PUBSPEC, `${pubspecWith('^1.0.0')}  gamma: ^1.0.0\n`);

    const run = await runPlan(
      planOf(upgradeStep('1.4.0')),
      scratch.ports(() => ok),
    );

    assert.equal(scratch.calls.length, 0);
    assert.match(run.results[0]?.failure?.summary ?? '', /does not match the pubspec/u);
  });

  it('says what else the lock moved, and when upgrade rewrote the pubspec', async () => {
    const scratch = new Scratch();
    const run = await runPlan(
      planOf(upgradeStep('1.4.0')),
      scratch.ports(() => {
        scratch.contents.set(PUBSPEC, `${pubspecWith('^1.0.0')}# touched\n`);
        scratch.contents.set(
          LOCK,
          lockWith('1.4.0').replace('version: "1.0.0"', 'version: "1.1.0"'),
        );
        return ok;
      }),
    );
    const report = reportRun('Updating alpha', run.results, []);

    assert.match(report.message, /pub upgrade changed app\/pubspec\.yaml/u);
    assert.match(report.message, /beta 1\.0\.0 → 1\.1\.0 in app/u);
  });

  it('reports pub’s refusal in its own words, never a secret in them, and a pubspec it changed anyway', async () => {
    const scratch = new Scratch();
    const run = await runPlan(
      planOf(addStep('9.0.0')),
      scratch.ports(() => {
        scratch.contents.set(PUBSPEC, pubspecWith('^9.0.0'));
        return {
          code: 65,
          output: [
            'Resolving dependencies...',
            "Because app depends on alpha ^9.0.0 which doesn't match any versions, version solving failed.",
            'Got socket error trying to find package alpha at https://user:hunter2-PLANTED@corp.example/S3CR3T/.',
            'Authorization: Bearer hunter2-PLANTED-token',
          ].join('\n'),
        };
      }),
    );
    const report = reportRun('Installing alpha', run.results, []);

    assert.equal(report.level, 'error');
    assert.match(report.message, /version solving failed/u);
    assert.match(report.message, /pubspec\.yaml was changed before the error/u);
    assert.doesNotMatch(
      `${report.message}\n${scratch.logged.join('\n')}`,
      /hunter2|PLANTED|S3CR3T/u,
    );
  });

  it('stops before the next step when the user cancels, never in the middle of one', async () => {
    const scratch = new Scratch();
    let cancel = false;
    const run = await runPlan(
      planOf(addStep('2.0.0'), addStep('3.0.0')),
      scratch.ports(
        () => {
          cancel = true;
          return { code: 1, output: 'x' };
        },
        () => cancel,
      ),
    );

    assert.equal(scratch.calls.length, 1);
    assert.equal(run.notRun, 1);
    assert.match(reportRun('Installing', run.results, [], run.notRun).message, /cancelled/u);
  });
});

describe('summarizeFailure', () => {
  it('keeps why pub refused and drops its progress', () => {
    assert.equal(
      summarizeFailure(
        'Resolving dependencies...\n"alpha" is already in "dependencies". Will try to update the constraint.\nBecause app depends on alpha ^9.0.0 which doesn\'t match any versions, version solving failed.\n',
      ),
      "Because app depends on alpha ^9.0.0 which doesn't match any versions, version solving failed.",
    );
  });
});
