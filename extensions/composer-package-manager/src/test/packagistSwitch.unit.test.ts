import assert from 'node:assert/strict';

import { allowDependencyMoves, planPackagist } from '../extension/changePlan';
import type { PlannedStep } from '../extension/changePlan';
import { checkPackagistExpectation, reportRun, runPlan } from '../extension/changeRun';
import { buildInvocation } from '../extension/composerCommands';
import { parseRepositories } from '../extension/repositories';
import { isWebviewToExtensionMessage } from '../shared/messages';
import { projectOf } from './support/projects';

const on = projectOf('on', [], { packagistDisabled: false });
const off = projectOf('off', [], { packagistDisabled: true });

const declared = (value: unknown, project = on) =>
  new Map([[project.uri, parseRepositories(value)]]);

describe('switching Packagist off and on', () => {
  it('is composer config on repositories.packagist.org, which takes false to switch off and --unset to switch on', () => {
    assert.deepEqual(
      buildInvocation('/opt/composer', { off: true, type: 'switchPackagist' }).args,
      ['config', '--no-interaction', '--no-ansi', 'repositories.packagist.org', 'false'],
    );
    assert.deepEqual(
      buildInvocation('/opt/composer', { off: false, type: 'switchPackagist' }).args,
      ['config', '--no-interaction', '--no-ansi', '--unset', 'repositories.packagist.org'],
    );
  });

  it('plans a step only where a project is not as asked, and ignores a project it did not discover', () => {
    const plan = planPackagist({
      off: [on.uri, 'file:///elsewhere/composer.json'],
      projects: [on, off],
    });

    assert.deepEqual(
      plan.steps.map((step) => [step.project.name, step.change]),
      [
        ['on', { off: true, type: 'switchPackagist' }],
        ['off', { off: false, type: 'switchPackagist' }],
      ],
    );
    assert.deepEqual(planPackagist({ off: [off.uri], projects: [on, off] }).steps, []);
  });

  it('never has a dependency to move', () => {
    const [step] = planPackagist({ off: [on.uri], projects: [on] }).steps;

    assert.equal(step && allowDependencyMoves(step), undefined);
  });

  it('is judged by whether the manifest now switches Packagist off, in any of the forms Composer writes', () => {
    const [switchOff] = planPackagist({ off: [on.uri], projects: [on] }).steps as [PlannedStep];
    const [switchOn] = planPackagist({ off: [], projects: [off] }).steps as [PlannedStep];

    for (const value of [
      [{ 'packagist.org': false }],
      { 'packagist.org': false },
      [{ packagist: false }],
    ]) {
      assert.deepEqual(checkPackagistExpectation(switchOff, declared(value)), []);
      assert.deepEqual(checkPackagistExpectation(switchOn, declared(value, off)), [
        'Packagist is still switched off in off.',
      ]);
    }

    assert.deepEqual(checkPackagistExpectation(switchOff, declared([])), [
      'Packagist is still switched on in on.',
    ]);
    assert.deepEqual(checkPackagistExpectation(switchOn, declared([], off)), []);
    assert.deepEqual(checkPackagistExpectation(switchOn, new Map()), [
      'off could not be read again after the change.',
    ]);
  });

  it('runs like any other change, and says a project with a lock is now out of date', async () => {
    const seen: string[][] = [];
    const [step] = planPackagist({ off: [on.uri], projects: [on] }).steps as [PlannedStep];
    const { results: outcomes } = await runPlan(
      { skipped: [], steps: [step] },
      {
        directoryOf: (project) => `/ws/${project.name}`,
        executable: '/opt/composer',
        log: () => undefined,
        readProjects: () => Promise.resolve([on]),
        readRepositories: () => Promise.resolve(declared([{ 'packagist.org': false }])),
        run: (invocation) => {
          seen.push([...invocation.args]);
          return Promise.resolve({ code: 0, output: '' });
        },
      },
    );

    assert.deepEqual(seen, [
      ['config', '--no-interaction', '--no-ansi', 'repositories.packagist.org', 'false'],
    ]);
    assert.deepEqual(outcomes[0]?.differences, []);
    assert.match(
      reportRun('Choosing', outcomes, []).message,
      /composer\.lock in on is now out of date/u,
    );
  });
});

describe('the messages that open a user file and choose where Packagist is used', () => {
  it('accepts only the two files, by name, and nothing that could be a path', () => {
    for (const file of ['auth', 'config']) {
      assert.equal(isWebviewToExtensionMessage({ file, type: 'openUserFile' }), true, file);
    }

    for (const message of [
      { file: '../auth.json', type: 'openUserFile' },
      { file: 'C:\\x', type: 'openUserFile' },
      { file: 'AUTH', type: 'openUserFile' },
      { type: 'openUserFile' },
      { file: 'auth', path: '/etc/passwd', type: 'openUserFile' },
    ]) {
      assert.equal(isWebviewToExtensionMessage(message), false, JSON.stringify(message));
    }
  });

  it('carries nothing for choosing Packagist, since the host lists the projects itself', () => {
    assert.equal(isWebviewToExtensionMessage({ type: 'choosePackagist' }), true);
    assert.equal(
      isWebviewToExtensionMessage({
        projects: ['file:///a/composer.json'],
        type: 'choosePackagist',
      }),
      false,
    );
  });
});
