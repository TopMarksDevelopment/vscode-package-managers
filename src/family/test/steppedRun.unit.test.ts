import assert from 'node:assert/strict';

import {
  offerCancel,
  runSteps,
  showReport,
  stoppedNotice,
  withStoppedNotice,
} from '../extension/steppedRun';
import type { Report } from '../extension/steppedRun';
import type { NotificationAction, UserInteraction } from '../extension/userInteraction';

/** Runs the steps in order, and says when each began and ended, so a test sees what was cut short. */
function recorder(): {
  readonly events: string[];
  readonly run: (step: string) => Promise<string>;
} {
  const events: string[] = [];

  return {
    events,
    run: async (step) => {
      events.push(`start ${step}`);
      await new Promise((resolve) => setTimeout(resolve, 1));
      events.push(`end ${step}`);
      return step.toUpperCase();
    },
  };
}

describe('runSteps', () => {
  it('runs every step, in order, when nothing is cancelled', async () => {
    const { events, run } = recorder();

    for (const cancelled of [undefined, () => false]) {
      events.length = 0;
      const outcome = await runSteps(['a', 'b', 'c'], cancelled, run);

      assert.deepEqual(outcome, { notRun: 0, results: ['A', 'B', 'C'] });
      assert.deepEqual(events, ['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
    }
  });

  it('runs one of three steps when cancelled after the first, skips two and reports two', async () => {
    const { events, run } = recorder();

    // The user presses Cancel while the first step runs.
    const outcome = await runSteps(['a', 'b', 'c'], () => events.includes('start a'), run);

    assert.deepEqual(outcome, { notRun: 2, results: ['A'] });
    assert.deepEqual(events, ['start a', 'end a']);
  });

  it('finishes the step under way and reports none left when cancelled during the last', async () => {
    const { events, run } = recorder();

    const outcome = await runSteps(['a', 'b', 'c'], () => events.includes('start c'), run);

    assert.deepEqual(outcome, { notRun: 0, results: ['A', 'B', 'C'] });
    assert.equal(events.at(-1), 'end c');
  });

  it('runs nothing, and reports every step, when cancelled before the first', async () => {
    const { events, run } = recorder();

    assert.deepEqual(await runSteps(['a', 'b'], () => true, run), { notRun: 2, results: [] });
    assert.deepEqual(events, []);
  });

  it('does not ask whether to stop after the last step, only before each one', async () => {
    const { run } = recorder();
    let asked = 0;

    await runSteps(['a', 'b', 'c'], () => ++asked < 0, run);

    assert.equal(asked, 3);
  });

  it('lets a step that throws end the run, as it would without the check', async () => {
    await assert.rejects(
      runSteps(['a', 'b'], undefined, () => Promise.reject(new Error('disk full'))),
      /disk full/u,
    );
  });
});

describe('offerCancel', () => {
  it('offers Cancel only when there is a step to cancel before', () => {
    assert.deepEqual(offerCancel(0), { cancellable: false });
    assert.deepEqual(offerCancel(1), { cancellable: false });
    assert.deepEqual(offerCancel(2), { cancellable: true });
  });
});

describe('stoppedNotice and withStoppedNotice', () => {
  it('says how many steps were not run, in the words every manager uses', () => {
    assert.equal(
      stoppedNotice(2),
      'Stopped because you cancelled: 2 steps not run, after the one under way finished.',
    );
    assert.equal(
      stoppedNotice(1),
      'Stopped because you cancelled: 1 step not run, after the one under way finished.',
    );
  });

  it('leaves a report alone when none were left', () => {
    const report: Report = { level: 'information', message: 'Updating finished.' };

    assert.equal(withStoppedNotice(report, 0), report);
  });

  it('adds the notice and makes an otherwise clean report a warning, keeping what else it holds', () => {
    const report = {
      level: 'information',
      message: 'Updating finished.',
      showOutput: true,
    } as const;

    assert.deepEqual(withStoppedNotice(report, 2), {
      level: 'warning',
      message:
        'Updating finished. Stopped because you cancelled: 2 steps not run, after the one under way finished.',
      showOutput: true,
    });
  });

  it('keeps an error an error', () => {
    const report: Report = { level: 'error', message: 'Updating failed in app.' };

    assert.equal(withStoppedNotice(report, 1).level, 'error');
  });
});

describe('showReport', () => {
  function shown(report: Report, action?: NotificationAction): string[] {
    const calls: string[] = [];
    const ui = {
      showError: (message: string, given?: NotificationAction) =>
        calls.push(`error ${message} ${given?.label ?? ''}`.trim()),
      showInformation: (message: string) => calls.push(`information ${message}`),
      showWarning: (message: string, given?: NotificationAction) =>
        calls.push(`warning ${message} ${given?.label ?? ''}`.trim()),
    } as unknown as UserInteraction;

    showReport(ui, report, action);

    return calls;
  }

  it('shows each level the way that level is shown', () => {
    const action = { label: 'Show Output', run: () => undefined };

    assert.deepEqual(shown({ level: 'information', message: 'a' }), ['information a']);
    assert.deepEqual(shown({ level: 'warning', message: 'b' }, action), ['warning b Show Output']);
    assert.deepEqual(shown({ level: 'error', message: 'c' }, action), ['error c Show Output']);
  });
});
