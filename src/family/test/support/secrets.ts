import assert from 'node:assert/strict';

/**
 * The approach every manager's credential test takes: plant a recognisable secret everywhere a
 * credential can come from (a token, a user name and password, an address, an environment
 * variable), run what the extension does, and search every output it has for the secret, as it is,
 * as it would be encoded into a header, and as part of a longer string. A new output is searched by
 * adding it to the call, not by writing another test.
 */

/** Matches each value, and the base64 of each (padding or not) that a Basic header would carry. */
export function leakPattern(...values: readonly string[]): RegExp {
  return new RegExp(
    values
      .flatMap((value) => [
        value,
        Buffer.from(value).toString('base64').replaceAll('=', ''),
        encodeURIComponent(value),
      ])
      .map((value) => value.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`))
      .join('|'),
    'u',
  );
}

/** Fails, naming the output, when any of the outputs holds a planted value. */
export function assertNoLeak(
  pattern: RegExp,
  outputs: Readonly<Record<string, unknown>>,
  context = '',
): void {
  for (const [name, output] of Object.entries(outputs)) {
    const text = typeof output === 'string' ? output : JSON.stringify(output);

    assert.doesNotMatch(text ?? '', pattern, `${name}${context ? ` (${context})` : ''}`);
  }
}
