import type { DependencyReference, ProjectSummary } from '../../shared/model';

/** A locked, comparable dependency unless the test says otherwise. */
export function dependency(
  name: string,
  overrides: Partial<DependencyReference> = {},
): DependencyReference {
  return { constraint: '^1.0', kind: 'runtime', local: false, name, ...overrides };
}

/** A dependency Composer locked at `version`, which is what makes it comparable. */
export function locked(
  name: string,
  version: string,
  overrides: Partial<DependencyReference> = {},
): DependencyReference {
  return dependency(name, { baseline: version, locked: version, ...overrides });
}

export function projectOf(
  name: string,
  packages: readonly DependencyReference[],
  overrides: Partial<ProjectSummary> = {},
): ProjectSummary {
  return {
    about: [],
    hasLock: true,
    name,
    notes: [],
    packagistDisabled: false,
    packages,
    relativePath: `${name}/composer.json`,
    uri: `file:///${name}/composer.json`,
    ...overrides,
  };
}
