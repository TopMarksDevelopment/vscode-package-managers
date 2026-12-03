import type { LockfileReader } from './reader';

/**
 * The version npm recorded for a dependency, read from `package-lock.json` or `npm-shrinkwrap.json`.
 * npm hoists, so the search walks outwards from the project's own `node_modules`.
 */
export function readPackageLock(text: string): LockfileReader | undefined {
  let lock: unknown;

  try {
    lock = JSON.parse(text);
  } catch {
    return undefined;
  }

  return {
    resolve: (projectPath, name) => resolvedFromPackageLock(lock, projectPath, name),
  };
}

export function resolvedFromPackageLock(
  lock: unknown,
  projectPath: string,
  name: string,
): string | undefined {
  const packages = (lock as { packages?: Record<string, { version?: unknown }> } | null)?.packages;

  if (typeof packages !== 'object' || packages === null) {
    return undefined;
  }

  const segments = projectPath.split('/').filter(Boolean);

  for (let depth = segments.length; depth >= 0; depth -= 1) {
    const prefix = segments.slice(0, depth).join('/');
    const version = packages[`${prefix ? `${prefix}/` : ''}node_modules/${name}`]?.version;

    if (typeof version === 'string') {
      return version;
    }
  }

  return undefined;
}
