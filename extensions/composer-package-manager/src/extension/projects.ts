import { capProjects } from '../../../../src/family/extension/projectCap';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import type { DependencyReference, ProjectSummary } from '../shared/model';
import { abandonedNotice } from './abandoned';
import { ambiguousSectionsReason } from './changeGuards';
import { satisfies, parseConstraint } from './constraints';
import { parseLock } from './lock';
import type { LockedPackage } from './lock';
import { parseManifest } from './manifest';
import type { ComposerManifest } from './manifest';
import { composeRepositories, usesPackagist } from './repositories';
import type { RepositoryDirective } from './repositories';
import { parseVersion } from './versions';

/**
 * The file access discovery needs. Locations are opaque strings (URIs in VS Code), so the logic
 * here is testable without a workspace. Reading never needs PHP or Composer.
 */
export interface WorkspaceFiles {
  displayPath(location: string): string;
  /** Every `composer.json` outside build output, `node_modules` and the default `vendor` folder. */
  findManifests(): Promise<readonly string[]>;
  /** Appends path segments, resolving `..`, so `join(manifest, '..')` is the manifest's folder. */
  join(location: string, ...segments: string[]): string;
  name(location: string): string;
  readText(location: string): Promise<string | undefined>;
}

export interface Discovery {
  /**
   * What each project (by uri) declares under `repositories`, addresses included, so it stays in
   * the host and out of every `ProjectSummary`.
   */
  readonly declarations: ReadonlyMap<string, readonly RepositoryDirective[]>;
  readonly projects: readonly ProjectSummary[];
  readonly warnings: readonly string[];
}

interface Candidate {
  readonly directory: string;
  readonly location: string;
  readonly manifest: ComposerManifest;
}

export async function discoverProjects(files: WorkspaceFiles): Promise<Discovery> {
  const locations = [...(await files.findManifests())].sort((left, right) =>
    files.displayPath(left).localeCompare(files.displayPath(right)),
  );
  const capped = capProjects(locations, 'composer.json files');
  const warnings: string[] = capped.warning ? [capped.warning] : [];
  const candidates: Candidate[] = [];

  for (const location of capped.read) {
    const text = await files.readText(location);

    if (text === undefined) {
      continue;
    }

    try {
      candidates.push({
        directory: files.join(location, '..'),
        location,
        manifest: parseManifest(text),
      });
    } catch (error) {
      warnings.push(
        `${files.displayPath(location)} is not a valid composer.json: ${toErrorMessage(error)}`,
      );
    }
  }

  const found = candidates.filter((candidate) => !isVendored(files, candidate, candidates));
  const notes = new Map<Candidate, string[]>(found.map((candidate) => [candidate, []]));
  const about = new Map<Candidate, string[]>(found.map((candidate) => [candidate, []]));
  const projects: ProjectSummary[] = [];
  const declarations = new Map<string, readonly RepositoryDirective[]>();

  for (const candidate of found) {
    const lockText = await files.readText(files.join(candidate.directory, 'composer.lock'));
    const lock = lockText === undefined ? undefined : parseLock(lockText);
    const relativePath = files.displayPath(candidate.location);

    if (lockText !== undefined && !lock) {
      warnings.push(
        `${files.displayPath(files.join(candidate.directory, 'composer.lock'))} is not a valid lockfile, so ${relativePath} shows constraints only.`,
      );
    }

    notes.get(candidate)?.push(...projectNotes(candidate.manifest, lock !== undefined));
    about.get(candidate)?.push(...projectAbout(candidate.manifest));
    projects.push({
      about: [],
      hasLock: lock !== undefined,
      name: candidate.manifest.name ?? files.name(candidate.directory),
      notes: [],
      packagistDisabled: !usesPackagist(
        composeRepositories([{ directives: candidate.manifest.repositories, origin: 'project' }]),
      ),
      packages: blockAmbiguous(
        candidate.manifest.dependencies.map((dependency) =>
          reference(dependency, lock?.get(dependency.name), lock !== undefined),
        ),
      ),
      relativePath,
      uri: candidate.location,
    });
    declarations.set(candidate.location, candidate.manifest.repositories);
  }

  recordMembers(files, found, projects, about);

  return {
    declarations,
    projects: projects.map((project, index) => ({
      ...project,
      about: about.get(found[index] as Candidate) ?? [],
      notes: notes.get(found[index] as Candidate) ?? [],
    })),
    warnings,
  };
}

/**
 * A dependency's own `composer.json` sits under its project's vendor directory, so it is not a
 * project. Folders merely named `vendor` are skipped by the search itself, which is why a real
 * project inside one is not found.
 */
function isVendored(
  files: WorkspaceFiles,
  candidate: Candidate,
  candidates: readonly Candidate[],
): boolean {
  return candidates.some((enclosing) => {
    if (enclosing === candidate) {
      return false;
    }

    const vendor = files.join(enclosing.directory, ...enclosing.manifest.vendorDir.split('/'));
    return candidate.directory === vendor || candidate.directory.startsWith(`${vendor}/`);
  });
}

/** Both declarations of a package named in `require` and `require-dev` are blocked, not either one. */
function blockAmbiguous(references: readonly DependencyReference[]): DependencyReference[] {
  const kinds = new Map<string, Set<DependencyReference['kind']>>();

  for (const entry of references) {
    kinds.set(entry.name, (kinds.get(entry.name) ?? new Set()).add(entry.kind));
  }

  return references.map((entry) =>
    (kinds.get(entry.name)?.size ?? 0) > 1
      ? { ...entry, changeBlockedReason: ambiguousSectionsReason(entry.name) }
      : entry,
  );
}

function reference(
  dependency: ComposerManifest['dependencies'][number],
  locked: LockedPackage | undefined,
  hasLock: boolean,
): DependencyReference {
  const base = { constraint: dependency.constraint, kind: dependency.kind, name: dependency.name };

  if (!hasLock) {
    return { ...base, local: false };
  }

  if (!locked) {
    return {
      ...base,
      local: false,
      note: 'composer.lock does not list this package; run composer update.',
    };
  }

  const version = parseVersion(locked.version);
  const withLock = {
    ...base,
    local: locked.local,
    locked: locked.version,
    ...(locked.abandoned ? { abandoned: abandonedNotice(locked.abandoned) } : {}),
    ...(locked.description ? { description: locked.description } : {}),
  };

  if (locked.local) {
    return { ...withLock, note: 'Installed from a local path, so there is no release to compare.' };
  }

  if (locked.aliased) {
    return {
      ...withLock,
      note: 'Locked through an inline alias, so its version cannot be ordered.',
    };
  }

  if (!version) {
    return { ...withLock, note: `Locked to ${locked.version}, a branch rather than a release.` };
  }

  const range = parseConstraint(dependency.constraint);
  const stale = range !== undefined && !satisfies(version, range);

  return {
    ...withLock,
    baseline: locked.version,
    ...(stale
      ? {
          note: `composer.lock is out of date: ${locked.version} does not satisfy ${dependency.constraint}. Run composer update.`,
        }
      : {}),
  };
}

function projectNotes(manifest: ComposerManifest, hasLock: boolean): string[] {
  return [
    ...(hasLock
      ? []
      : [
          'No composer.lock: constraints are shown, and no version is assumed to be installed. A change edits composer.json only, because Composer runs with --no-update.',
        ]),
    ...(manifest.mergePlugin
      ? ['Uses composer-merge-plugin: requirements from other manifests are not listed here.']
      : []),
  ];
}

function projectAbout(manifest: ComposerManifest): string[] {
  return manifest.platform.length > 0
    ? [
        `Platform requirements, not packages: ${manifest.platform.map((entry) => `${entry.name} ${entry.constraint}`).join(', ')}.`,
      ]
    : [];
}

/**
 * Composer has no workspaces. A monorepo's root declares its packages as `path` repositories, and
 * each package is an ordinary project; the relation is only recorded, as a note on the member.
 */
function recordMembers(
  files: WorkspaceFiles,
  candidates: readonly Candidate[],
  projects: readonly ProjectSummary[],
  about: ReadonlyMap<Candidate, string[]>,
): void {
  candidates.forEach((root, rootIndex) => {
    for (const url of root.manifest.pathRepositories) {
      const segments = url
        .replaceAll('\\', '/')
        .split('/')
        .filter((segment) => segment !== '' && segment !== '.');
      const wildcard = segments.at(-1) === '*';
      const fixed = wildcard ? segments.slice(0, -1) : segments;

      if (
        url.startsWith('/') ||
        /^[a-z]:|^[a-z]+:\/\//iu.test(url) ||
        fixed.some((segment) => /[*?{[]/u.test(segment))
      ) {
        continue;
      }

      const target = files.join(root.directory, ...fixed);

      candidates.forEach((member) => {
        const isMember = wildcard
          ? files.join(member.directory, '..') === target
          : member.directory === target;

        const memberNotes = about.get(member);
        const note = `Used by ${projects[rootIndex]?.name ?? 'the root project'} as a path repository.`;

        if (isMember && member !== root && memberNotes && !memberNotes.includes(note)) {
          memberNotes.push(note);
        }
      });
    }
  });
}
