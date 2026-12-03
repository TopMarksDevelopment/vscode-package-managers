import { globMatches } from '../../../../src/family/extension/glob';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import type { DependencyReference, LockStatus, ProjectSummary } from '../shared/model';
import { isValidCrateName } from '../shared/names';
import { projectBlockReason } from './changeGuards';
import type { CargoConfiguration, CratesIoRoute, RegistryRoute } from './config';
import type { CargoLock } from './lock';
import { lockedVersion, MAX_LOCK_CHARACTERS, parseLock } from './lock';
import type { CargoManifest, ManifestDependency } from './manifest';
import { MAX_MANIFEST_CHARACTERS, parseManifest } from './manifest';

/**
 * The file access discovery needs. Locations are opaque strings (URIs in VS Code), so the logic
 * here is testable without a workspace. Reading never needs Rust or Cargo.
 */
export interface WorkspaceFiles {
  displayPath(location: string): string;
  /** Every `Cargo.toml` outside `target`, `vendor`, `node_modules` and `.git`. */
  findManifests(): Promise<readonly string[]>;
  /** The file-system path of a location, which is where Cargo's configuration is looked for. */
  fsPath(location: string): string;
  /** Appends path segments, resolving `..`, so `join(manifest, '..')` is the manifest's folder. */
  join(location: string, ...segments: string[]): string;
  name(location: string): string;
  /** The text, read to no more than one character past `maxCharacters`; undefined when absent. */
  readText(location: string, maxCharacters: number): Promise<string | undefined>;
}

export interface Discovery {
  readonly projects: readonly ProjectSummary[];
  readonly warnings: readonly string[];
}

interface Candidate {
  readonly directory: string;
  readonly location: string;
  readonly manifest: CargoManifest;
}

/** The longest a members pattern is read, which is far more than any real one. */
const MAX_PATTERN = 1024;

/** More manifests than any real repository has; the search asks for one more, to notice. */
export const MAX_MANIFESTS = 1000;

/**
 * Work of deciding which workspace each package belongs to, counted in characters: a pattern
 * matched against a folder costs at most their lengths' product. A repository's own manifests could
 * otherwise hold the extension host on it, before trust. 1,000 packages under 5 roots of 4 members
 * of 20 characters, 40 deep, spend some 17 million; an ordinary one, well under a million.
 */
const MAX_MEMBERSHIP_WORK = 100_000_000;

/** Said when no project is listed because which workspace each belongs to could not be told. */
const MEMBERSHIP_UNKNOWN =
  'This view cannot work out which workspace each project belongs to: a [workspace] lists more than 200 members or exclude entries, or its patterns would take too long to match against the packages here. It lists no project, so nothing is changed here; open a smaller folder, or change the projects in a terminal.';

class MembershipUnknown extends Error {}

export async function discoverProjects(
  files: WorkspaceFiles,
  configuration: CargoConfiguration,
): Promise<Discovery> {
  const locations = [...(await files.findManifests())].sort((left, right) =>
    files.displayPath(left).localeCompare(files.displayPath(right)),
  );

  // A manifest past the bound could be any package's workspace root, so none is read as a project.
  if (locations.length > MAX_MANIFESTS) {
    return {
      projects: [],
      warnings: [
        `The workspace has more than 1,000 Cargo.toml files, more than this view reads, so it cannot tell which workspace each package belongs to and lists no project. Open a smaller folder.`,
        ...configuration.warnings,
      ],
    };
  }

  const warnings: string[] = [];
  const candidates: Candidate[] = [];

  for (const location of locations) {
    const text = await files.readText(location, MAX_MANIFEST_CHARACTERS);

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
        `${files.displayPath(location)} is not a valid Cargo.toml: ${toErrorMessage(error)}`,
      );
    }
  }

  let membership: Map<Candidate, Candidate>;

  try {
    membership = workspaceMembership(files, candidates);
  } catch (error) {
    if (!(error instanceof MembershipUnknown)) {
      throw error;
    }

    return { projects: [], warnings: [...warnings, MEMBERSHIP_UNKNOWN, ...configuration.warnings] };
  }

  const locks = new Map<string, Promise<{ lock?: CargoLock; status: LockStatus }>>();
  const projects: ProjectSummary[] = [];

  for (const candidate of candidates) {
    const { manifest } = candidate;

    if (!manifest.package && !manifest.workspace) {
      continue;
    }

    const root = membership.get(candidate);
    const lockFolder = root?.directory ?? candidate.directory;
    let read = locks.get(lockFolder);

    if (!read) {
      read = readLock(files, lockFolder);
      locks.set(lockFolder, read);
    }

    const { lock, status } = await read;
    const directory = files.fsPath(candidate.directory);
    const route: Routes = {
      cratesIo: await configuration.cratesIo(directory),
      registries: await registryRoutes(configuration, directory, [
        ...manifest.dependencies,
        ...((root?.manifest.workspace ?? manifest.workspace)?.dependencies.values() ?? []),
      ]),
    };
    const notes = projectNotes(files, candidates, candidate, root, status);
    const declared = manifest.package
      ? manifest.dependencies.map((dependency) =>
          reference(resolveInherited(dependency, root ?? candidate), {
            lock,
            member: manifest.package?.name ?? '',
            route,
          }),
        )
      : [];
    const inherited = workspaceDependencies(candidate, candidates, membership, route);
    const reason = projectBlockReason({ lock: status, virtual: !manifest.package });
    const blocked = reason === undefined ? {} : { changeBlockedReason: reason };

    projects.push({
      lock: status,
      name: manifest.package?.name ?? `${files.name(candidate.directory)} (workspace)`,
      notes,
      packages: [...declared, ...inherited],
      relativePath: files.displayPath(candidate.location),
      uri: candidate.location,
      ...projectRustVersion(candidate, root),
      ...blocked,
      ...(status.kind === 'none' ? { canCreateLock: true as const } : {}),
      ...(root
        ? {
            workspace: {
              name: root.manifest.package?.name ?? `${files.name(root.directory)} (workspace)`,
              uri: root.location,
            },
          }
        : {}),
    });
  }

  return { projects, warnings: [...warnings, ...configuration.warnings] };
}

async function readLock(
  files: WorkspaceFiles,
  folder: string,
): Promise<{ lock?: CargoLock; status: LockStatus }> {
  const location = files.join(folder, 'Cargo.lock');
  const relativePath = files.displayPath(location);
  const text = await files.readText(location, MAX_LOCK_CHARACTERS);

  if (text === undefined) {
    return { status: { kind: 'none' } };
  }

  const lock = parseLock(text);

  return lock.kind === 'read'
    ? { lock, status: { kind: 'read', relativePath, version: lock.version } }
    : { status: { kind: 'unread', reason: lock.reason, relativePath } };
}

/**
 * The workspace each package belongs to. Cargo looks upward from a package for the first manifest
 * with `[workspace]`; the package is its member when the root names it in `members` (and not in
 * `exclude`), when it is the root itself, or when a member depends on it by a path inside the root's
 * folder. A package under a root that does not include it is not a member: Cargo refuses to build
 * it, which the project says.
 */
function workspaceMembership(
  files: WorkspaceFiles,
  candidates: readonly Candidate[],
): Map<Candidate, Candidate> {
  const membership = new Map<Candidate, Candidate>();
  const byDirectory = new Map(candidates.map((candidate) => [candidate.directory, candidate]));
  const roots = candidates.filter((candidate) => candidate.manifest.workspace);
  let budget = MAX_MEMBERSHIP_WORK;
  const charge = (steps: number): void => {
    budget -= steps;

    if (budget < 0) {
      throw new MembershipUnknown();
    }
  };

  if (roots.some((root) => root.manifest.workspace?.patternsUnread === true)) {
    throw new MembershipUnknown();
  }

  // A pattern costs at most its length times the folder's, each plus one; `exclude` is matched at
  // every folder above too, so it is charged once for each.
  const partsOf = (patterns: readonly string[] = []): number =>
    patterns.reduce((sum, pattern) => sum + pattern.length + 1, 0);
  const costs = new Map(
    roots.map(
      (root) =>
        [
          root,
          {
            exclude: partsOf(root.manifest.workspace?.exclude),
            members: partsOf(root.manifest.workspace?.members),
          },
        ] as const,
    ),
  );

  charge(candidates.length * roots.length);

  const nearest = new Map(
    candidates.map((candidate) => [candidate, nearestRoot(candidate, roots)] as const),
  );

  for (const root of roots) {
    const { workspace } = root.manifest;
    const queue: Candidate[] = [];
    const add = (member: Candidate): void => {
      if (!membership.has(member) && member.manifest.package) {
        membership.set(member, root);
        queue.push(member);
      }
    };

    add(root);

    for (const candidate of candidates) {
      const relative = relativeFolder(root.directory, candidate.directory);

      charge(1);

      if (relative !== undefined && candidate !== root && nearest.get(candidate) === root) {
        const depth = relative.split('/').length;
        const cost = costs.get(root);

        charge(((cost?.members ?? 0) + (cost?.exclude ?? 0) * depth) * (relative.length + 1));
      }

      if (
        candidate !== root &&
        relative !== undefined &&
        nearest.get(candidate) === root &&
        (workspace?.members ?? []).some((pattern) => memberPatternMatches(pattern, relative)) &&
        !(workspace?.exclude ?? []).some((pattern) => excludes(pattern, relative))
      ) {
        add(candidate);
      }
    }

    // Path dependencies inside the root's folder are members too, and so are theirs.
    for (let next = 0; next < queue.length; next += 1) {
      const member = queue[next] as Candidate;

      charge(member.manifest.dependencies.length + 1);

      for (const dependency of member.manifest.dependencies) {
        if (dependency.path === undefined) {
          continue;
        }

        const folder = files.join(member.directory, ...dependency.path.split(/[\\/]/u));
        const target = byDirectory.get(folder);

        if (target && relativeFolder(root.directory, folder) !== undefined) {
          add(target);
        }
      }
    }
  }

  return membership;
}

function nearestRoot(candidate: Candidate, roots: readonly Candidate[]): Candidate | undefined {
  let nearest: Candidate | undefined;

  for (const root of roots) {
    if (
      relativeFolder(root.directory, candidate.directory) !== undefined &&
      (!nearest || root.directory.length > nearest.directory.length)
    ) {
      nearest = root;
    }
  }

  return nearest;
}

/** `crates/a` for a folder under the root, `''` for the root, undefined for one outside it. */
function relativeFolder(root: string, folder: string): string | undefined {
  if (folder === root) {
    return '';
  }

  return folder.startsWith(`${root}/`) ? folder.slice(root.length + 1) : undefined;
}

/** `exclude` names folders, and excludes what is under them too. */
function excludes(pattern: string, folder: string): boolean {
  const segments = folder.split('/');

  return segments.some((_, index) =>
    memberPatternMatches(pattern, segments.slice(0, index + 1).join('/')),
  );
}

/**
 * Whether a `members` pattern names a folder, segment by segment: `*` is any run within one
 * segment and `**` any number of whole segments. Cargo's globs also have `?` and `[…]`, which are
 * read here as themselves. The table is filled once, so the time is at most the product of the two.
 */
export function memberPatternMatches(pattern: string, folder: string): boolean {
  if (pattern.length > MAX_PATTERN) {
    return false;
  }

  const want = segmentsOf(pattern);
  const have = segmentsOf(folder);
  // matches[i][j]: the first i segments of the pattern cover the first j of the folder.
  let previous = Array.from({ length: have.length + 1 }, (_, j) => j === 0);

  for (const part of want) {
    const current = Array.from({ length: have.length + 1 }, () => false);

    for (let j = 0; j <= have.length; j += 1) {
      current[j] =
        part === '**'
          ? Boolean(previous[j]) || (j > 0 && Boolean(current[j - 1]))
          : j > 0 && Boolean(previous[j - 1]) && globMatches(part, have[j - 1] ?? '');
    }

    previous = current;
  }

  return Boolean(previous[have.length]);
}

function segmentsOf(path: string): string[] {
  return path.split(/[\\/]/u).filter((segment) => segment !== '' && segment !== '.');
}

/** A `name.workspace = true` dependency, with the root's requirement, source and real name. */
function resolveInherited(dependency: ManifestDependency, root: Candidate): ManifestDependency {
  if (!dependency.inherited) {
    return dependency;
  }

  const declared = root.manifest.workspace?.dependencies.get(dependency.key);

  return declared ? { ...declared, ...pick(dependency), inherited: true } : dependency;
}

function pick(dependency: ManifestDependency): Pick<ManifestDependency, 'kind' | 'key'> & {
  optional: boolean;
  target?: string;
} {
  return {
    key: dependency.key,
    kind: dependency.kind,
    optional: dependency.optional,
    ...(dependency.target === undefined ? {} : { target: dependency.target }),
  };
}

function reference(
  dependency: ManifestDependency,
  context: {
    readonly lock: CargoLock | undefined;
    readonly member: string;
    readonly route: Routes;
  },
): DependencyReference {
  const skippedReason = skipReason(dependency, context.route);
  const registryId = registryIdOf(dependency, context.route);
  const base: DependencyReference = {
    inherited: dependency.inherited,
    key: dependency.key,
    kind: dependency.kind,
    name: dependency.name,
    optional: dependency.optional,
    source: dependency.source,
    ...(dependency.registry === undefined ? {} : { registry: dependency.registry }),
    ...(registryId === undefined ? {} : { registryId }),
    ...(dependency.requirement === undefined ? {} : { requirement: dependency.requirement }),
    ...(dependency.target === undefined ? {} : { target: dependency.target }),
    ...(skippedReason === undefined ? {} : { skippedReason }),
    ...(dependency.featureNamed ? { featureNamed: true as const } : {}),
  };

  if (dependency.source !== 'registry') {
    return {
      ...base,
      note:
        dependency.source === 'path'
          ? 'A path dependency: it is part of the workspace, so there is no release to compare.'
          : 'From a Git repository, so there is no release to compare.',
    };
  }

  if (!context.lock) {
    return base;
  }

  const found = lockedVersion(
    context.lock,
    context.member,
    dependency.name,
    dependency.requirement,
  );

  return 'version' in found
    ? { ...base, baseline: found.version }
    : { ...base, note: found.reason };
}

/** Where lookups go for one project: crates.io, and each registry its dependencies name. */
interface Routes {
  readonly cratesIo: CratesIoRoute;
  readonly registries: ReadonlyMap<string, RegistryRoute>;
}

/** The registries the dependencies name by name, each resolved once for the project's folder. */
async function registryRoutes(
  configuration: CargoConfiguration,
  directory: string,
  dependencies: readonly { readonly registry?: string; readonly registryIndex?: unknown }[],
): Promise<ReadonlyMap<string, RegistryRoute>> {
  const names = new Set(
    dependencies.flatMap((dependency) =>
      dependency.registry !== undefined &&
      dependency.registry !== 'crates-io' &&
      !dependency.registryIndex
        ? [dependency.registry]
        : [],
    ),
  );

  return new Map(
    await Promise.all(
      [...names].map(
        async (name) => [name, await configuration.registryRoute(name, directory)] as const,
      ),
    ),
  );
}

/** The opaque id of the registry a dependency is asked of, when it is not crates.io itself. */
function registryIdOf(
  dependency: { readonly registry?: string; readonly source: string },
  routes: Routes,
): string | undefined {
  if (dependency.source !== 'registry') {
    return undefined;
  }

  if (dependency.registry === undefined || dependency.registry === 'crates-io') {
    // crates.io replaced by a sparse mirror: its crates are asked of the mirror.
    return routes.cratesIo.kind === 'mirror' ? routes.cratesIo.digest : undefined;
  }

  const registry = routes.registries.get(dependency.registry);

  return registry?.kind === 'registry' ? registry.digest : undefined;
}

/** Why a registry dependency is not asked about, when it is not. */
function skipReason(dependency: ManifestDependency, routes: Routes): string | undefined {
  if (dependency.source !== 'registry') {
    return undefined;
  }

  if (dependency.inherited && dependency.requirement === undefined) {
    return 'Inherits from [workspace.dependencies], which no workspace declares for it.';
  }

  if (!isValidCrateName(dependency.name)) {
    return `${dependency.name.slice(0, 64)} is not a name crates.io accepts, so it is not looked up.`;
  }

  if (dependency.registryIndex) {
    return 'Its registry is named by address, which this version does not ask.';
  }

  if (dependency.registry !== undefined && dependency.registry !== 'crates-io') {
    const registry = routes.registries.get(dependency.registry);

    return registry?.kind === 'skipped' ? registry.reason : undefined;
  }

  return 'reason' in routes.cratesIo ? routes.cratesIo.reason : undefined;
}

/** A root's `[workspace.dependencies]`, each with the members that inherit it. */
function workspaceDependencies(
  root: Candidate,
  candidates: readonly Candidate[],
  membership: ReadonlyMap<Candidate, Candidate>,
  route: Routes,
): DependencyReference[] {
  const declared = root.manifest.workspace?.dependencies;

  if (!declared) {
    return [];
  }

  const users = new Map<string, Set<string>>();

  for (const candidate of candidates) {
    if (membership.get(candidate) !== root) {
      continue;
    }

    for (const dependency of candidate.manifest.dependencies) {
      if (dependency.inherited) {
        const names = users.get(dependency.key) ?? new Set<string>();
        names.add(candidate.manifest.package?.name ?? '');
        users.set(dependency.key, names);
      }
    }
  }

  return [...declared.values()].map((entry) => {
    const inheritedBy = [...(users.get(entry.key) ?? [])];
    const skippedReason = skipReason({ ...entry, inherited: false, kind: 'workspace' }, route);
    const registryId = registryIdOf(entry, route);

    return {
      inherited: false,
      key: entry.key,
      kind: 'workspace',
      name: entry.name,
      note:
        inheritedBy.length > 0
          ? `Inherited by ${inheritedBy.join(', ')}.`
          : 'No member inherits it.',
      optional: entry.optional,
      source: entry.source,
      ...(entry.registry === undefined ? {} : { registry: entry.registry }),
      ...(registryId === undefined ? {} : { registryId }),
      ...(entry.requirement === undefined ? {} : { requirement: entry.requirement }),
      ...(skippedReason === undefined ? {} : { skippedReason }),
    };
  });
}

function projectNotes(
  files: WorkspaceFiles,
  candidates: readonly Candidate[],
  candidate: Candidate,
  root: Candidate | undefined,
  lock: LockStatus,
): string[] {
  const notes: string[] = [];

  if (!candidate.manifest.package) {
    notes.push(
      'A virtual workspace root: it has no package, and these are its [workspace.dependencies], which members inherit. Their versions are on the members.',
    );
  }

  const enclosing = nearestRoot(
    candidate,
    candidates.filter((other) => other.manifest.workspace),
  );

  if (!root && enclosing && enclosing !== candidate) {
    const excluded = (enclosing.manifest.workspace?.exclude ?? []).some((pattern) =>
      excludes(pattern, relativeFolder(enclosing.directory, candidate.directory) ?? ''),
    );

    if (!excluded) {
      notes.push(
        `It is inside the workspace at ${files.displayPath(enclosing.location)} but not a member of the workspace, which Cargo refuses until it is added to members or exclude.`,
      );
    }
  }

  if (lock.kind === 'none') {
    notes.push(
      'No Cargo.lock: requirements are shown, and no version is assumed to be installed. Cargo writes one the first time it resolves the project.',
    );
  } else if (lock.kind === 'unread') {
    notes.push(`${lock.relativePath} is not read: ${lock.reason}`);
  }

  return notes;
}

/** The `rust-version` a package declares, or inherits from `[workspace.package]` of its root. */
function projectRustVersion(
  candidate: Candidate,
  root: Candidate | undefined,
): { readonly rustVersion: string } | Record<string, never> {
  const declared = candidate.manifest.package;
  const rustVersion = declared?.rustVersionInherited
    ? (root ?? candidate).manifest.workspace?.rustVersion
    : declared?.rustVersion;

  return rustVersion ? { rustVersion } : {};
}
