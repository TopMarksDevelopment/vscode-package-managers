/**
 * What the suite against a real Dart does when it finds none. On a developer's machine it skips,
 * because Dart is optional there. CI sets `REQUIRE_DART=1` where it has installed one (the Linux
 * job only), so a broken install fails the job instead of letting the suite pass by skipping.
 */
export function describeWithDart(
  dart: string | undefined,
  title: string,
  body: (this: Mocha.Suite) => void,
): void {
  if (dart) {
    describe(title, body);
  } else if (process.env.REQUIRE_DART === '1') {
    describe(title, () => {
      it('has a Dart to run against', () => {
        throw new Error(
          'REQUIRE_DART=1, but no dart was found on the PATH, so the tests against a real Dart cannot run.',
        );
      });
    });
  } else {
    describe.skip(title, body);
  }
}
