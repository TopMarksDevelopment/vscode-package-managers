import assert from 'node:assert/strict';

import { createCoalescedPoster } from '../extension/coalescedPoster';

const DELAY_MS = 5;
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function recorder(): { readonly count: () => number; readonly post: () => Promise<void> } {
  let posts = 0;

  return {
    count: () => posts,
    post: () => {
      posts += 1;
      return Promise.resolve();
    },
  };
}

describe('createCoalescedPoster', () => {
  it('turns a burst of scheduled posts into one, after the pause', async () => {
    const { count, post } = recorder();
    const poster = createCoalescedPoster(post, DELAY_MS);

    poster.schedule();
    poster.schedule();
    poster.schedule();
    assert.equal(count(), 0);

    await wait(DELAY_MS * 4);
    assert.equal(count(), 1);
  });

  it('posts again for a change that arrives after the pause', async () => {
    const { count, post } = recorder();
    const poster = createCoalescedPoster(post, DELAY_MS);

    poster.schedule();
    await wait(DELAY_MS * 4);
    poster.schedule();
    await wait(DELAY_MS * 4);

    assert.equal(count(), 2);
  });

  it('posts at once and drops the post that was waiting', async () => {
    const { count, post } = recorder();
    const poster = createCoalescedPoster(post, DELAY_MS);

    poster.schedule();
    await poster.now();
    assert.equal(count(), 1);

    await wait(DELAY_MS * 4);
    assert.equal(count(), 1);
  });

  it('passes on the result of an immediate post', async () => {
    const poster = createCoalescedPoster(() => Promise.reject(new Error('view is gone')), DELAY_MS);

    await assert.rejects(poster.now(), /view is gone/u);
  });

  it('posts nothing once disposed', async () => {
    const { count, post } = recorder();
    const poster = createCoalescedPoster(post, DELAY_MS);

    poster.schedule();
    poster.dispose();
    await wait(DELAY_MS * 4);

    assert.equal(count(), 0);
  });
});
