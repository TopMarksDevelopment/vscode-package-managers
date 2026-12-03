import { symlinkSync } from 'node:fs';

/** What is skipped, and why, when this machine may not make a symbolic link. */
export const NO_PRIVILEGE =
  'skipped: this Windows account may not make a symbolic link (EPERM); CI and Developer Mode can';

/**
 * Makes a symbolic link for a test, as `symlinkSync` does. On Windows a link that is not a junction
 * needs a privilege a desktop account may not hold: only then, when making it fails with `EPERM`
 * and `CI` is not set, the test is skipped, with the reason in its title. Any other failure, and
 * any failure on CI, is thrown, so the test still fails, and where links can be made (CI's Windows
 * runners, Linux, macOS) it runs.
 */
export function linkOrSkip(
  test: Mocha.Context,
  target: string,
  location: string,
  type?: 'dir' | 'file' | 'junction',
  make: typeof symlinkSync = symlinkSync,
  env: NodeJS.ProcessEnv = process.env,
): void {
  try {
    make(target, location, type);
  } catch (error) {
    // CI's runners can make links, so there a refused one fails the test rather than hide it.
    const onCi = env.CI !== undefined && env.CI !== '' && env.CI.toLowerCase() !== 'false';

    if ((error as NodeJS.ErrnoException).code === 'EPERM' && !onCi) {
      const runnable = test.currentTest ?? test.test;

      if (runnable && !runnable.title.endsWith(`(${NO_PRIVILEGE})`)) {
        runnable.title = `${runnable.title} (${NO_PRIVILEGE})`;
      }

      test.skip();
    }

    throw error;
  }
}
