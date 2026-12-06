import type {
  DependencyKind,
  DependencyReference,
  ManagerSource,
  PackageManagerName,
} from '../shared/model';

const DEPENDENCY_SECTIONS: readonly (readonly [string, DependencyKind])[] = [
  ['dependencies', 'runtime'],
  ['devDependencies', 'development'],
  ['optionalDependencies', 'optional'],
  ['peerDependencies', 'peer'],
];

const LOCKFILES: Readonly<Record<string, PackageManagerName>> = {
  'bun.lock': 'bun',
  'bun.lockb': 'bun',
  'npm-shrinkwrap.json': 'npm',
  'package-lock.json': 'npm',
  'pnpm-lock.yaml': 'pnpm',
  'yarn.lock': 'yarn',
};

export const LOCKFILE_NAMES: readonly string[] = Object.keys(LOCKFILES);

export interface ParsedManifest {
  readonly dependencies: readonly Omit<DependencyReference, 'resolved'>[];
  readonly name?: string;
  readonly packageManager?: string;
  /**
   * `engines.vscode` as written, when the manifest has one. Anything but a string is kept as an
   * empty one, so it reads as a range that cannot be used rather than as no engine at all.
   */
  readonly vscodeEngine?: string;
}

export interface ManagerChoice {
  readonly blockedReason?: string;
  readonly manager: PackageManagerName;
  readonly source: ManagerSource;
}

/** Reads the parts of a `package.json` that matter here, tolerating fields of the wrong type. */
export function parseManifest(text: string): ParsedManifest {
  const document: unknown = JSON.parse(text);

  if (typeof document !== 'object' || document === null || Array.isArray(document)) {
    throw new Error('The manifest is not a JSON object.');
  }

  const record = document as Record<string, unknown>;
  const dependencies = DEPENDENCY_SECTIONS.flatMap(([section, kind]) => {
    const entries = record[section];

    if (typeof entries !== 'object' || entries === null || Array.isArray(entries)) {
      return [];
    }

    return Object.entries(entries as Record<string, unknown>).flatMap(([name, range]) =>
      typeof range === 'string' ? [{ kind, name, range }] : [],
    );
  });

  const engines = record.engines;
  const vscodeEngine =
    typeof engines === 'object' &&
    engines !== null &&
    !Array.isArray(engines) &&
    Object.hasOwn(engines, 'vscode')
      ? (engines as Record<string, unknown>).vscode
      : undefined;

  return {
    dependencies,
    ...(vscodeEngine === undefined
      ? {}
      : { vscodeEngine: typeof vscodeEngine === 'string' ? vscodeEngine : '' }),
    ...(typeof record.name === 'string' && record.name ? { name: record.name } : {}),
    ...(typeof record.packageManager === 'string' ? { packageManager: record.packageManager } : {}),
  };
}

/**
 * The executable must come from the project's own metadata, so a mutation never runs the wrong tool
 * against a lockfile it would rewrite. `packageManager` wins, then the nearest directory (the
 * project's, then its ancestors') that holds lockfiles; two managers' lockfiles in the same
 * directory are ambiguous and block writes. With no evidence at all the configured default is used,
 * and only when it names a manager this view knows: the setting can come from a workspace's own
 * settings, and the name is the command that is run, so anything else is npm.
 */
export function chooseManager(
  declared: string | undefined,
  lockfilesNearestFirst: readonly (readonly string[])[],
  fallback: string,
): ManagerChoice {
  const declaredName = declared?.split('@', 1)[0];

  if (declaredName && isManagerName(declaredName)) {
    return { manager: declaredName, source: 'packageManager' };
  }

  const nearest = lockfilesNearestFirst.find((names) => names.some((name) => name in LOCKFILES));

  if (nearest) {
    const managers = [
      ...new Set(nearest.flatMap((name) => (name in LOCKFILES ? [LOCKFILES[name]] : []))),
    ] as PackageManagerName[];
    const [first] = managers;

    if (managers.length > 1 && first) {
      return {
        blockedReason: `Lockfiles for ${managers.join(' and ')} are present, so the package manager is ambiguous. Set the packageManager field in package.json.`,
        manager: first,
        source: 'lockfile',
      };
    }

    if (first) {
      return { manager: first, source: 'lockfile' };
    }
  }

  return { manager: isManagerName(fallback) ? fallback : 'npm', source: 'default' };
}

function isManagerName(name: string): name is PackageManagerName {
  return name === 'bun' || name === 'npm' || name === 'pnpm' || name === 'yarn';
}
