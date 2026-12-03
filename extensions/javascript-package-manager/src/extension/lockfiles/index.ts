import type { PackageManagerName } from '../../shared/model';
import { readBunLock } from './bunLock';
import { readPackageLock } from './packageLock';
import { readPnpmLock } from './pnpmLock';
import type { LockfileReader } from './reader';
import { readYarnLock } from './yarnLock';

export type { LockfileReader } from './reader';
export { resolvedFromPackageLock } from './packageLock';

/** The lockfile a manager writes that this extension can read, in the order it prefers them. */
export const READABLE_LOCKFILES: Readonly<Record<PackageManagerName, readonly string[]>> = {
  bun: ['bun.lock'],
  npm: ['package-lock.json', 'npm-shrinkwrap.json'],
  pnpm: ['pnpm-lock.yaml'],
  yarn: ['yarn.lock'],
};

/** A lockfile bigger than this is not read: it only costs the versions it would have given. */
export const MAX_LOCKFILE_CHARACTERS = 50_000_000;

/** A reader for the text of a lockfile, or nothing when the text is not one this can read. */
export function readLockfile(
  manager: PackageManagerName,
  text: string,
): LockfileReader | undefined {
  if (text.length > MAX_LOCKFILE_CHARACTERS) {
    return undefined;
  }

  switch (manager) {
    case 'bun':
      return readBunLock(text);
    case 'npm':
      return readPackageLock(text);
    case 'pnpm':
      return readPnpmLock(text);
    case 'yarn':
      return readYarnLock(text);
  }
}
