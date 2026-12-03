import { stripByteOrderMark } from './manifest';

export interface LockedPackage {
  /** `true`, or the replacement package's name, as `composer.lock` records it. */
  readonly abandoned?: string | true;
  /** An inline alias (`dev-main as 1.0.0`) was used, so the locked version is not a release. */
  readonly aliased: boolean;
  readonly description?: string;
  /** The package is installed from a local path, so no registry knows its version. */
  readonly local: boolean;
  readonly name: string;
  readonly version: string;
}

/**
 * The packages `composer install` would install, keyed by lowercase name. The vendor directory is
 * never read: a lockfile says what will be installed, and `installed.json` can disagree with it
 * when an install has not run. Returns undefined when the text is not a readable lockfile.
 */
export function parseLock(text: string): ReadonlyMap<string, LockedPackage> | undefined {
  let root: unknown;

  try {
    root = JSON.parse(stripByteOrderMark(text));
  } catch {
    return undefined;
  }

  if (!isRecord(root)) {
    return undefined;
  }

  const aliased = new Set(
    (Array.isArray(root.aliases) ? root.aliases : []).flatMap((alias) =>
      isRecord(alias) && typeof alias.package === 'string' ? [alias.package.toLowerCase()] : [],
    ),
  );
  const locked = new Map<string, LockedPackage>();

  for (const field of ['packages', 'packages-dev']) {
    for (const entry of Array.isArray(root[field]) ? (root[field] as unknown[]) : []) {
      if (!isRecord(entry) || typeof entry.name !== 'string' || typeof entry.version !== 'string') {
        continue;
      }

      const name = entry.name.toLowerCase();
      const dist = isRecord(entry.dist) ? entry.dist : {};

      locked.set(name, {
        aliased: aliased.has(name),
        local: dist.type === 'path',
        name,
        version: entry.version,
        ...(typeof entry.abandoned === 'string' || entry.abandoned === true
          ? { abandoned: entry.abandoned }
          : {}),
        ...(typeof entry.description === 'string' && entry.description
          ? { description: entry.description }
          : {}),
      });
    }
  }

  return locked;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
