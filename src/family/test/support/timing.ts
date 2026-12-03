import assert from 'node:assert/strict';

/**
 * Fails when `work` takes longer than `limitMs`. A pattern that backtracks without end cannot be
 * stopped from inside, so the sizes a test passes are chosen to make a slow version take seconds
 * and a linear one well under a millisecond; the limit is generous for a loaded machine.
 */
export function assertFast(what: string, work: () => unknown, limitMs = 250): void {
  const start = performance.now();

  work();

  const elapsed = performance.now() - start;

  assert.ok(elapsed < limitMs, `${what} took ${Math.round(elapsed)} ms, over ${limitMs} ms`);
}
