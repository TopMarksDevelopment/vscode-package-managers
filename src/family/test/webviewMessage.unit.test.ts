import assert from 'node:assert/strict';

import { receiveWebviewMessage } from '../extension/webviewMessage';

interface Message {
  readonly type: string;
}

const isMessage = (value: unknown): value is Message =>
  typeof value === 'object' && value !== null && typeof (value as Message).type === 'string';

describe('receiveWebviewMessage', () => {
  function receive(message: unknown, handle: (message: Message) => Promise<void>) {
    const logged: string[] = [];
    const shown: string[] = [];

    return receiveWebviewMessage(message, {
      handle,
      isValid: isMessage,
      output: { appendLine: (line) => logged.push(line) },
      showError: (text) => shown.push(text),
    }).then(() => ({ logged, shown }));
  }

  it('ignores what the manager’s validator does not accept, and says so in the log only', async () => {
    const { logged, shown } = await receive({ nothing: true }, () => {
      throw new Error('must not be handled');
    });

    assert.deepEqual(shown, []);
    assert.equal(logged.length, 1);
  });

  it('logs a failure while handling a message with each address in it reduced to its host', async () => {
    const { logged, shown } = await receive({ type: 'install' }, () =>
      Promise.reject(
        new Error('fetch https://deploy:s3cret@feed.test/s3cret/index.json?k=s3cret failed'),
      ),
    );

    assert.equal(logged.length, 1);
    assert.match(logged[0] ?? '', /^Handling install failed: fetch feed\.test failed$/u);
    assert.doesNotMatch(logged.join('\n'), /s3cret|deploy/u);
    // What the user is shown carries no detail at all.
    assert.equal(shown.length, 1);
    assert.doesNotMatch(shown[0] ?? '', /feed\.test|s3cret/u);
  });

  it('logs a thing that is not an error the same way', async () => {
    const { logged } = await receive({ type: 'install' }, () =>
      Promise.reject('https://u:s3cret@host.test/x' as unknown as Error),
    );

    assert.doesNotMatch(logged.join('\n'), /s3cret/u);
  });
});
