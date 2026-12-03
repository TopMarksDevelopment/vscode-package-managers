import assert from 'node:assert/strict';

import { createRefreshSchedule } from '../extension/refreshSchedule';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));

describe('createRefreshSchedule', () => {
  it('runs one refresh for a burst of changes', async () => {
    const runs: unknown[] = [];
    const schedule = createRefreshSchedule((options) => runs.push(options), 5);

    schedule.schedule();
    schedule.schedule();
    schedule.schedule();
    await settle();

    assert.deepEqual(runs, [{}]);
  });

  it('forgets every answer when any change in the burst asked for it, whichever came last', async () => {
    const runs: unknown[] = [];
    const schedule = createRefreshSchedule((options) => runs.push(options), 5);

    schedule.schedule({ clearResponses: true });
    schedule.schedule();
    await settle();

    assert.deepEqual(runs, [{ clearResponses: true }]);
  });

  it('does not carry the request to the refresh after', async () => {
    const runs: unknown[] = [];
    const schedule = createRefreshSchedule((options) => runs.push(options), 5);

    schedule.schedule({ clearResponses: true });
    await settle();
    schedule.schedule();
    await settle();

    assert.deepEqual(runs, [{ clearResponses: true }, {}]);
  });

  it('runs nothing once disposed', async () => {
    const runs: unknown[] = [];
    const schedule = createRefreshSchedule((options) => runs.push(options), 5);

    schedule.schedule();
    schedule.dispose();
    await settle();

    assert.deepEqual(runs, []);
  });
});
