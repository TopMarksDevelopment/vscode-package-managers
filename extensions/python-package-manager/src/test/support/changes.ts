import type {
  DependencyReference,
  InstalledPackage,
  PackageInstall,
  ProjectSummary,
} from '../../shared/model';
import { buildInstalledPackages } from '../../extension/installedPackages';
import type { PackageLookup } from '../../extension/installedPackages';

/** A dependency as discovery lists it, for tests of what is planned and run from the list. */
export const reference = (
  name: string,
  requirement: string | undefined,
  baseline: string | undefined,
  overrides: Partial<DependencyReference> = {},
): DependencyReference => ({
  name,
  pinned: requirement?.startsWith('==') === true,
  section: { kind: 'runtime' },
  source: 'index',
  syntax: 'pep440',
  table: 'project',
  ...(baseline === undefined ? {} : { baseline }),
  ...(requirement === undefined ? {} : { requirement }),
  ...overrides,
});

export const project = (
  name: string,
  packages: readonly DependencyReference[],
  overrides: Partial<ProjectSummary> = {},
): ProjectSummary => ({
  kind: 'pyproject',
  lock: { kind: 'read', relativePath: `${name}/uv.lock` },
  name,
  notes: [],
  packages,
  relativePath: `${name}/pyproject.toml`,
  sections: [],
  tool: 'uv',
  uri: `file:///work/${name}/pyproject.toml`,
  ...overrides,
});

/** The index's versions of a package, newest first, all with a wheel. */
export const found = (...versions: string[]): PackageLookup => ({
  status: 'found',
  truncated: false,
  versions: versions.map((version) => ({ version, wheel: true, yanked: false })),
});

export const listOf = (
  projects: readonly ProjectSummary[],
  lookups: Readonly<Record<string, PackageLookup>> = {},
): InstalledPackage[] => buildInstalledPackages(projects, new Map(Object.entries(lookups)));

export const installOf = (
  packages: readonly InstalledPackage[],
  id: string,
  projectName: string,
): PackageInstall | undefined =>
  packages
    .find((entry) => entry.id === id)
    ?.installs.find((install) => install.projectName === projectName);
