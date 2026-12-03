import assert from 'node:assert/strict';

import { titleReason } from '../webview/changeState';

describe('titleReason', () => {
  it('gives the reason a disabled button may show, which the view also says in text', () => {
    assert.equal(
      titleReason({ reason: 'Trust this workspace to make changes.', writable: false }),
      'Trust this workspace to make changes.',
    );
    assert.equal(titleReason({ writable: true }), undefined);
  });

  it('gives none for a change that is running, which the progress notice already says', () => {
    assert.equal(
      titleReason({
        busy: true,
        reason: 'Wait for the current change to finish.',
        writable: false,
      }),
      undefined,
    );
  });
});
