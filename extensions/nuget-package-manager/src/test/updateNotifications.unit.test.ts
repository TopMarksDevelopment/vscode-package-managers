import assert from 'node:assert/strict';

import type {
  PackageUpdate,
  StartupUpdateCheck,
  UpdateNotificationChoice,
} from '../extension/packages/updateNotifications';
import { announceNewUpdates } from '../extension/packages/updateNotifications';

describe('startup update notifications', () => {
  function createCheck(choice: UpdateNotificationChoice = undefined) {
    const stored = new Map<string, unknown>();
    const record = { disabled: 0, messages: [] as string[], shown: 0 };
    let updates: readonly PackageUpdate[] = [];
    const check: StartupUpdateCheck = {
      disable: () => {
        record.disabled += 1;
        return Promise.resolve();
      },
      findUpdates: () => Promise.resolve(updates),
      notify: (message) => {
        record.messages.push(message);
        return Promise.resolve(choice);
      },
      showUpdates: () => {
        record.shown += 1;
        return Promise.resolve();
      },
      state: {
        get: (key) => stored.get(key),
        update: (key, value) => {
          stored.set(key, value);
          return Promise.resolve();
        },
      },
    };

    return {
      check,
      record,
      setUpdates: (next: readonly PackageUpdate[]) => {
        updates = next;
      },
    };
  }

  it('announces each set of updates once, and again only when a newer version appears', async () => {
    const { check, record, setUpdates } = createCheck();
    setUpdates([
      { id: 'Serilog', version: '4.2.0' },
      { id: 'Polly', version: '8.5.0' },
    ]);

    await announceNewUpdates(check);
    await announceNewUpdates(check);
    assert.deepEqual(record.messages, ['2 NuGet package updates are available.']);

    setUpdates([{ id: 'serilog', version: '4.2.0' }]);
    await announceNewUpdates(check);
    assert.equal(record.messages.length, 1);

    setUpdates([{ id: 'Serilog', version: '4.3.0' }]);
    await announceNewUpdates(check);
    assert.deepEqual(record.messages.at(-1), 'A NuGet package update is available: Serilog 4.3.0.');
  });

  it('stays quiet without updates and follows the chosen action', async () => {
    const quiet = createCheck('show');
    await announceNewUpdates(quiet.check);
    assert.deepEqual(quiet.record.messages, []);

    quiet.setUpdates([{ id: 'Serilog', version: '4.2.0' }]);
    await announceNewUpdates(quiet.check);
    assert.equal(quiet.record.shown, 1);

    const disabling = createCheck('disable');
    disabling.setUpdates([{ id: 'Serilog', version: '4.2.0' }]);
    await announceNewUpdates(disabling.check);
    assert.equal(disabling.record.disabled, 1);
    assert.equal(disabling.record.shown, 0);
  });

  it('treats unreadable stored state as nothing announced', async () => {
    const { check, record, setUpdates } = createCheck();
    await check.state.update('topMarksNuGetPackageManager.announcedUpdates', 'corrupt');
    setUpdates([{ id: 'Serilog', version: '4.2.0' }]);

    await announceNewUpdates(check);
    assert.equal(record.messages.length, 1);
  });
});
