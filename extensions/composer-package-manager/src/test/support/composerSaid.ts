import assert from 'node:assert/strict';

import { filterToolOutput } from '../../../../../src/family/extension/toolOutput';

/** A GitHub token of any kind: personal, OAuth, user-to-server, server-to-server, refresh, fine-grained. */
const GITHUB_TOKEN = /\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]+/gu;
/**
 * The value Composer quotes when it refuses a token, which it wraps onto as many lines as the
 * terminal needs, so only its own quotes bound it. Bounded, since the text is Composer's.
 */
const REFUSED_TOKEN = /(contains invalid characters: ")[^"]{0,4096}(")/gu;

/**
 * What a test against a real Composer may print of Composer's output in an assertion message, which
 * reaches a CI log: the extension's own filter for the output channel, then any GitHub token
 * hidden, because a runner's global auth.json can hold the job's and Composer quotes it in an error
 * of its own that no "name: value" pattern catches.
 */
export function composerSaid(output: string): string {
  return filterToolOutput(output).replace(REFUSED_TOKEN, '$1***$2').replace(GITHUB_TOKEN, '***');
}

/**
 * `assert.match` against Composer's raw output, which a pattern may need (an `http://` the filter
 * would change), with only `composerSaid`'s version of it in the message when it fails.
 */
export function assertComposerSaid(output: string, pattern: RegExp): void {
  assert.match(output, pattern, composerSaid(output));
}

/** `assert.doesNotMatch` against Composer's raw output, with `composerSaid`'s version in the message. */
export function assertComposerDidNotSay(output: string, pattern: RegExp): void {
  assert.doesNotMatch(output, pattern, composerSaid(output));
}
