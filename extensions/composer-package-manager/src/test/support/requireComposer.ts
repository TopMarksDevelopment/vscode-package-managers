/**
 * What a suite that needs a real Composer does when it finds none. On a developer's machine it
 * skips, because Composer is optional there. CI sets `REQUIRE_COMPOSER=1` where it has installed
 * one, so a runner that loses it fails the job instead of letting the suite pass by skipping.
 */
export function skipWithoutComposer(context: Mocha.Context): never {
  if (process.env.REQUIRE_COMPOSER === '1') {
    throw new Error(
      'REQUIRE_COMPOSER=1, but no Composer 2 was found, so the tests against a real Composer cannot run.',
    );
  }

  return context.skip();
}
