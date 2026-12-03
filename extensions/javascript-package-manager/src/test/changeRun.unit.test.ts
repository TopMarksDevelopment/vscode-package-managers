import assert from 'node:assert/strict';

import type { CommandResult, CommandRunner } from '../../../../src/family/extension/commandRunner';
import { reportChanges, runChanges } from '../extension/changeRun';
import type { RunPorts } from '../extension/changeRun';
import type { PlannedChange } from '../extension/installPlan';
import type { ProjectSummary } from '../shared/model';

function project(name: string): ProjectSummary {
  return {
    manager: 'npm',
    managerSource: 'lockfile',
    name,
    packages: [],
    relativePath: `${name}/package.json`,
    uri: `file:///${name}/package.json`,
  };
}

const updating = (name: string): PlannedChange => ({
  change: { kind: 'runtime', name: 'left-pad', type: 'add', version: '1.3.0' },
  project: project(name),
});

const threeProjects = [updating('web'), updating('api'), updating('docs')];

function harness(results: (call: number) => CommandResult = () => ({ code: 0, output: 'ok' })): {
  readonly events: string[];
  readonly logged: string[];
  readonly ports: RunPorts;
} {
  const events: string[] = [];
  const logged: string[] = [];
  let calls = 0;
  const run: CommandRunner = async (_invocation, cwd) => {
    const call = calls++;
    events.push(`start ${call} ${cwd}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
    events.push(`end ${call}`);
    return results(call);
  };

  return {
    events,
    logged,
    ports: { directoryOf: (entry) => `/ws/${entry.name}`, log: (text) => logged.push(text), run },
  };
}

describe('runChanges', () => {
  it('logs what the package manager printed with each address reduced to its host and each token hidden', async () => {
    const { logged, ports } = harness(() => ({
      code: 1,
      output: [
        'npm error 401 Unauthorized - GET https://deploy:s3cret@registry.example.test/t0k3n/left-pad?k=s3cret',
        'npm error //registry.example.test/:_authToken=s3cret',
      ].join('\n'),
    }));

    await runChanges([updating('web')], ports);

    assert.doesNotMatch(logged.join('\n'), /s3cret|t0k3n/u);
    assert.match(logged.join('\n'), /401 Unauthorized - GET registry\.example\.test/u);
    assert.match(logged.join('\n'), /_authToken=\*\*\*/u);
  });

  it('runs one command at a time, in order, each in its own project folder', async () => {
    const { events, logged, ports } = harness();

    await runChanges(threeProjects, ports);

    assert.deepEqual(events, [
      'start 0 /ws/web',
      'end 0',
      'start 1 /ws/api',
      'end 1',
      'start 2 /ws/docs',
      'end 2',
    ]);
    assert.deepEqual(logged.slice(0, 2), ['web: npm install --save left-pad@1.3.0', 'ok']);
  });

  it('runs one of three steps when cancelled after the first, skips two and reports two', async () => {
    const { events, ports } = harness();

    // The user presses Cancel while the first command runs.
    const { notRun, results } = await runChanges(threeProjects, {
      ...ports,
      cancelled: () => events.includes('start 0 /ws/web'),
    });

    assert.equal(results.length, 1);
    assert.equal(notRun, 2);
    assert.deepEqual(events, ['start 0 /ws/web', 'end 0']);
    assert.deepEqual(reportChanges('Updating left-pad', results, notRun), {
      level: 'warning',
      message:
        'Updating left-pad finished. Stopped because you cancelled: 2 steps not run, after the one under way finished.',
    });
  });

  it('finishes the step under way and reports none left when cancelled during the last', async () => {
    const { events, ports } = harness();

    const { notRun, results } = await runChanges(threeProjects, {
      ...ports,
      cancelled: () => events.includes('start 2 /ws/docs'),
    });

    assert.equal(results.length, 3);
    assert.equal(notRun, 0);
    assert.deepEqual(reportChanges('Updating left-pad', results, notRun), {
      level: 'information',
      message: 'Updating left-pad finished.',
    });
  });

  it('changes nothing about a plan that is not cancelled', async () => {
    const { ports } = harness();

    for (const cancelled of [undefined, () => false]) {
      const { notRun, results } = await runChanges(threeProjects, {
        ...ports,
        ...(cancelled ? { cancelled } : {}),
      });

      assert.equal(results.length, 3);
      assert.equal(notRun, 0);
    }
  });

  it('runs nothing for a project whose folder is not on this disk, and says so', async () => {
    const { events, ports } = harness();
    const { results } = await runChanges(threeProjects, {
      ...ports,
      directoryOf: (entry) => (entry.name === 'api' ? undefined : `/ws/${entry.name}`),
    });

    assert.deepEqual(
      events.filter((event) => event.startsWith('start')),
      ['start 0 /ws/web', 'start 1 /ws/docs'],
    );
    assert.match(results[1]?.failure ?? '', /^api \(.*not on this disk/u);
  });

  it('does not stop at a command that failed, and names it', async () => {
    const { ports } = harness((call) => ({ code: call === 1 ? 1 : 0, output: '' }));
    const { notRun, results } = await runChanges(threeProjects, ports);

    assert.equal(results.length, 3);
    assert.deepEqual(reportChanges('Updating left-pad', results, notRun), {
      level: 'error',
      message:
        'Updating left-pad failed in api (npm exited with code 1). See the output channel for the command output.',
    });
  });

  it('keeps an error an error when a cancel also left steps, and says so', async () => {
    const { events, ports } = harness(() => ({ code: 2, output: '' }));
    const { notRun, results } = await runChanges(threeProjects, {
      ...ports,
      cancelled: () => events.includes('start 0 /ws/web'),
    });

    assert.deepEqual(reportChanges('Updating left-pad', results, notRun), {
      level: 'error',
      message:
        'Updating left-pad failed in web (npm exited with code 2). See the output channel for the command output. Stopped because you cancelled: 2 steps not run, after the one under way finished.',
    });
  });
});
