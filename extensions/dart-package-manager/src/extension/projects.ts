import { globMatches } from '../../../../src/family/extension/glob';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import type {
  DependencyReference,
  DependencySection,
  LockStatus,
  ProjectSummary,
} from '../shared/model';
import type { Lock, LockedPackage } from './lock';
import { MAX_LOCK_CHARACTERS, parseLock } from './lock';
import type { Declaration, Pubspec } from './pubspec';
import { MAX_PUBSPEC_CHARACTERS, parsePubspec, parsePubspecOverrides } from './pubspec';
import { normalizeHostedUrl } from './hostedUrl';
import type { Route, RouteContext } from './routes';
import { routeOf } from './routes';
import { allows, parseConstraint, parseVersion } from './versions';

/**
 * The file access discovery needs. Locations are opaque strings (URIs in VS Code), so the logic
 * here is testable without a workspace. Reading never needs Dart or a network.
 */
export interface WorkspaceFiles {
  displayPath(location: string): string;
  /**
   * Every `pubspec.yaml` outside the folders that are never a project's own (`.dart_tool`, `build`,
   * `.pub-cache`, `.pub`, `node_modules`, `.git`, `.symlinks`, `.plugin_symlinks`, `ephemeral`).
   */
  findFiles(): Promise<{ readonly pubspecs: readonly string[] }>;
  /** Appends path segments, resolving `..`, so `join(file, '..')` is the file's folder. */
  join(location: string, ...segments: string[]): string;
  /** The text, read to no more than one character past `maxCharacters`; undefined when absent. */
  readText(location: string, maxCharacters: number): Promise<string | undefined>;
}

/** A repository a declaration is looked up in, with the name it is asked for there. */
export type RepositoryRoute = Extract<Route, { kind: 'repository' }>;

/** Names one declaration of one project: a package may be declared in several, in two sections. */
export function declarationKey(
  projectUri: string,
  section: DependencySection,
  name: string,
): string {
  return `${projectUri}\n${section}\n${name}`;
}

/**
 * The repository a hosted declaration names, as a change must keep it: the default repository (no
 * `hosted:` key), an address (normalised), or one pub would refuse. Kept in the host: an address
 * may carry a path the user considers private.
 */
export type HostedSource =
  | { readonly kind: 'default' }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'url'; readonly url: string };

export interface Discovery {
  /**
   * Where each declaration is looked up, by `declarationKey`; absent for one that is looked up
   * nowhere. Kept in the host, like `routes`, since an address may carry a private path.
   */
  readonly declarations: ReadonlyMap<string, RepositoryRoute>;
  /** The repository each hosted declaration names, by `declarationKey`, whatever the trust. */
  readonly hostedSources: ReadonlyMap<string, HostedSource>;
  readonly projects: readonly ProjectSummary[];
  /**
   * Where each package is looked up, by name: every repository a declaration of it routes to,
   * once each. Kept in the host: an address may carry a path the user considers private.
   */
  readonly routes: ReadonlyMap<string, readonly Extract<Route, { kind: 'repository' }>[]>;
  readonly warnings: readonly string[];
}

/** More projects than any real repository has; a repository chooses how many it holds. */
export const MAX_PROJECTS = 1000;

/**
 * Work of deciding which workspace each package belongs to, counted in characters: roots × entries
 * × packages, an entry's length times the package folder's, which bounds the matching of every
 * segment. A repository's own pubspecs could otherwise hold the extension host on it, before trust.
 * 1,000 pubspecs under roots of 10 entries of 20 characters, with folders of 100, spend some 21
 * million; an ordinary workspace, well under a million.
 */
const MAX_MEMBERSHIP_WORK = 100_000_000;

/** Said when no project is listed because which workspace each belongs to could not be told. */
const MEMBERSHIP_UNKNOWN =
  'This view cannot work out which workspace each package belongs to: the workspace entries would take too long to match against the packages here. It lists no project, so nothing is changed here; open a smaller folder, or change the packages in a terminal.';

class MembershipUnknown extends Error {}

/** The glob syntax pub reads (package:glob) that this view does not: only `*` within a segment. */
const UNREAD_GLOB = /[?[\]{}]|\*\*/u;

interface Candidate {
  readonly directory: string;
  readonly location: string;
  /** Why the file could not be read; the project is shown with the reason and no rows. */
  readonly unreadReason?: string;
  readonly notes: string[];
  readonly overrides: readonly Declaration[];
  readonly overridesFile: boolean;
  readonly pubspec?: Pubspec;
  readonly resolution?: string;
  readonly workspace?: readonly string[];
}

interface Membership {
  /** The topmost workspace root, which holds the one lock and `.dart_tool` of the workspace. */
  readonly top: Candidate;
  /** The root that lists this member directly. */
  readonly parent: Candidate;
}

export async function discoverProjects(
  files: WorkspaceFiles,
  context: RouteContext,
): Promise<Discovery> {
  const found = await files.findFiles();
  const pubspecs = [...found.pubspecs].sort((left, right) => left.localeCompare(right));
  const warnings: string[] = [];

  if (pubspecs.length > MAX_PROJECTS) {
    warnings.push(
      `The workspace has more than ${String(MAX_PROJECTS)} pubspec.yaml files; only the first ${String(MAX_PROJECTS)} are read.`,
    );
  }

  const candidates: Candidate[] = [];

  for (const location of pubspecs.slice(0, MAX_PROJECTS)) {
    const candidate = await readCandidate(files, location);

    if (candidate) {
      candidates.push(candidate);
    }
  }

  let membership: Workspaces;

  try {
    membership = workspaces(candidates, files);
  } catch (error) {
    if (!(error instanceof MembershipUnknown)) {
      throw error;
    }

    // A membership half worked out could decide which lock a change writes, so nothing is listed.
    return {
      declarations: new Map(),
      hostedSources: new Map(),
      projects: [],
      routes: new Map(),
      warnings: [...warnings, MEMBERSHIP_UNKNOWN],
    };
  }

  const locks = new Map<string, Promise<LockRead>>();
  const lockOf = (directory: string): Promise<LockRead> => {
    const location = files.join(directory, 'pubspec.lock');
    const known = locks.get(location) ?? readLock(files, location);

    locks.set(location, known);
    return known;
  };
  const flutterRoots = flutterWorkspaces(candidates, membership);
  const projects: ProjectSummary[] = [];
  const routes = new Map<string, Extract<Route, { kind: 'repository' }>[]>();
  const declarations = new Map<string, RepositoryRoute>();
  const hostedSources = new Map<string, HostedSource>();

  for (const candidate of candidates) {
    const member = membership.members.get(candidate);
    const isRoot = candidate.workspace !== undefined && member === undefined;
    const declares =
      (candidate.pubspec?.dependencies.length ?? 0) +
        (candidate.pubspec?.devDependencies.length ?? 0) >
      0;

    // A workspace root that declares nothing (the site's `name: _`) is the workspace, not a project.
    if (isRoot && !declares && candidate.unreadReason === undefined) {
      continue;
    }

    const root = member?.top ?? candidate;
    const lock = await lockOf(root.directory);
    const notes = [...candidate.notes, ...(membership.notes.get(candidate) ?? [])];
    const overrides = new Map<string, string>();

    for (const source of [member?.top, candidate]) {
      for (const declaration of source?.overrides ?? []) {
        overrides.set(
          declaration.name,
          source === candidate
            ? `Overridden in ${candidate.overridesFile ? 'pubspec_overrides.yaml' : 'dependency_overrides'}: the override, not the constraint, decides the version.`
            : 'Overridden by the workspace root: the override, not the constraint, decides the version.',
        );
      }
    }

    if (candidate.unreadReason !== undefined) {
      notes.push(`pubspec.yaml could not be read: ${candidate.unreadReason}`);
    }

    if (lock.kind === 'unread') {
      notes.push(`${files.displayPath(lock.location)} could not be read: ${lock.reason}`);
    }

    notes.push(...(lock.kind === 'read' ? lock.lock.problems : []));

    const packages = candidate.pubspec
      ? references(candidate.pubspec, {
          context,
          declarations,
          hostedSources,
          lock: lock.kind === 'read' ? lock.lock : undefined,
          overrides,
          projectUri: candidate.location,
          routes,
          // A workspace's own packages depend on each other by path and have no lock entries.
          siblings: new Set(
            candidates
              .filter((other) => (membership.members.get(other)?.top ?? other) === root)
              .flatMap((other) => (other.pubspec?.name ? [other.pubspec.name] : [])),
          ),
        })
      : [];

    const lockStale =
      lock.kind === 'read'
        ? staleReason(
            packages,
            // The lock is this project's own when it sits beside it; its direct entries are then
            // what this pubspec declares.
            root === candidate ? lock.lock : undefined,
            candidate.pubspec,
          )
        : undefined;

    projects.push({
      environment: candidate.pubspec?.environment ?? {},
      flutter: flutterRoots.has(root),
      ignoredAdvisories: candidate.pubspec?.ignoredAdvisories ?? [],
      lock: lockStatus(files, lock),
      name: candidate.pubspec?.name ?? files.displayPath(candidate.directory),
      notes: [...new Set(notes)],
      packages,
      relativePath: files.displayPath(candidate.location),
      uri: candidate.location,
      ...(lockStale === undefined ? {} : { lockStale }),
      ...(candidate.unreadReason === undefined ? {} : { unread: true as const }),
      ...(member
        ? {
            workspace: {
              name: member.top.pubspec?.name ?? files.displayPath(member.top.directory),
              uri: member.top.location,
            },
          }
        : {}),
    });
  }

  return { declarations, hostedSources, projects, routes, warnings };
}

async function readCandidate(
  files: WorkspaceFiles,
  location: string,
): Promise<Candidate | undefined> {
  const directory = files.join(location, '..');
  const text = await files.readText(location, MAX_PUBSPEC_CHARACTERS);

  if (text === undefined) {
    return undefined;
  }

  let pubspec: Pubspec;

  try {
    pubspec = parsePubspec(text);
  } catch (error) {
    return {
      directory,
      location,
      notes: [],
      overrides: [],
      overridesFile: false,
      unreadReason: toErrorMessage(error),
    };
  }

  // A pubspec with no name is not a package: pub would refuse it, and Flutter's tooling keeps
  // such files of its own.
  if (pubspec.name === undefined) {
    return undefined;
  }

  const notes = [...pubspec.problems];
  const overridesLocation = files.join(directory, 'pubspec_overrides.yaml');
  const overridesText = await files.readText(overridesLocation, MAX_PUBSPEC_CHARACTERS);
  let overrides = pubspec.overrides;
  let overridesFile = false;
  let workspace = pubspec.workspace;
  let resolution = pubspec.resolution;

  if (overridesText !== undefined) {
    try {
      // Read before membership is decided: the file can change `workspace` and `resolution`.
      const read = parsePubspecOverrides(overridesText);

      notes.push(...read.problems);
      overridesFile = read.overrides !== undefined;
      overrides = read.overrides ?? overrides;
      workspace = read.workspace ?? workspace;
      resolution = read.resolution ?? resolution;
    } catch (error) {
      notes.push(
        `pubspec_overrides.yaml could not be read, so it is not applied: ${toErrorMessage(error)}`,
      );
    }
  }

  const twice = pubspec.dependencies.filter((declaration) =>
    pubspec.devDependencies.some((dev) => dev.name === declaration.name),
  );

  if (twice.length > 0) {
    notes.push(
      `${twice.map((declaration) => declaration.name).join(', ')} ${twice.length === 1 ? 'is' : 'are'} in both dependencies and dev_dependencies; pub accepts that, and the entry in dependencies is the one it resolves.`,
    );
  }

  return {
    directory,
    location,
    notes,
    overrides: overrides ?? [],
    overridesFile,
    pubspec,
    ...(resolution === undefined ? {} : { resolution }),
    ...(workspace === undefined ? {} : { workspace }),
  };
}

interface Workspaces {
  readonly members: ReadonlyMap<Candidate, Membership>;
  readonly notes: ReadonlyMap<Candidate, string[]>;
}

/**
 * Pub workspaces (Dart 3.6 and later): a root's `workspace` lists folders, or from Dart 3.11 globs,
 * relative to it; a member that is itself a root brings its own members; every member says
 * `resolution: workspace`, and pub refuses a workspace where either side is missing. An entry that
 * leaves the root's folder is named and not followed, and of glob syntax only `*` within one
 * segment is read (the family's bounded `globMatches`); anything else is named.
 */
function workspaces(candidates: readonly Candidate[], files: WorkspaceFiles): Workspaces {
  const byDirectory = new Map(candidates.map((candidate) => [candidate.directory, candidate]));
  const members = new Map<Candidate, Membership>();
  const notes = new Map<Candidate, string[]>();
  const note = (candidate: Candidate, text: string): void => {
    notes.set(candidate, [...(notes.get(candidate) ?? []), text]);
  };
  const listedBy = new Map<Candidate, Candidate>();
  let budget = MAX_MEMBERSHIP_WORK;
  const charge = (steps: number): void => {
    budget -= steps;

    if (budget < 0) {
      throw new MembershipUnknown();
    }
  };

  for (const root of candidates) {
    for (const entry of root.workspace ?? []) {
      charge(1);

      const pattern = entry.replace(/^\.\//u, '').replace(/\/+$/u, '');
      const segments = pattern.split('/');

      if (
        pattern === '' ||
        pattern.startsWith('/') ||
        /^[a-z]:/iu.test(pattern) ||
        pattern.includes('\\') ||
        segments.some((segment) => segment === '..' || segment === '.' || segment === '')
      ) {
        note(
          root,
          'A workspace entry leaves the workspace folder or is not a folder, so it is not followed.',
        );
        continue;
      }

      if (UNREAD_GLOB.test(pattern)) {
        note(
          root,
          'A workspace entry uses glob syntax this view does not read (only * within a folder name), so it is not followed.',
        );
        continue;
      }

      const prefix = `${root.directory}/`;
      let matched = 0;

      for (const candidate of candidates) {
        charge((pattern.length + 1) * (candidate.directory.length + 1));

        if (candidate === root || !candidate.directory.startsWith(prefix)) {
          continue;
        }

        const relative = candidate.directory.slice(prefix.length).split('/');

        if (
          relative.length === segments.length &&
          segments.every((segment, index) => globMatches(segment, relative[index] ?? ''))
        ) {
          matched += 1;
          listedBy.set(candidate, listedBy.get(candidate) ?? root);
        }
      }

      if (
        matched === 0 &&
        !pattern.includes('*') &&
        !byDirectory.has(files.join(root.directory, pattern))
      ) {
        note(root, 'A workspace entry names a folder with no pubspec.yaml this view could read.');
      }
    }
  }

  const topOf = (candidate: Candidate, seen: Set<Candidate>): Candidate => {
    const parent = listedBy.get(candidate);

    if (!parent || seen.has(parent)) {
      return candidate;
    }

    seen.add(candidate);
    return topOf(parent, seen);
  };

  for (const candidate of candidates) {
    const parent = listedBy.get(candidate);

    if (parent && candidate.resolution === 'workspace') {
      members.set(candidate, { parent, top: topOf(candidate, new Set()) });
    } else if (parent) {
      note(
        candidate,
        `${parent.pubspec?.name ?? 'A workspace'} lists it as a member, but it does not say resolution: workspace, which pub refuses.`,
      );
    } else if (candidate.resolution === 'workspace') {
      note(
        candidate,
        'It says resolution: workspace, but no workspace in this folder lists it, which pub refuses.',
      );
    }
  }

  return { members, notes };
}

/** The roots of the workspaces (or the lone packages) where any package depends on Flutter. */
function flutterWorkspaces(
  candidates: readonly Candidate[],
  membership: Workspaces,
): Set<Candidate> {
  const roots = new Set<Candidate>();

  for (const candidate of candidates) {
    const declarations = [
      ...(candidate.pubspec?.dependencies ?? []),
      ...(candidate.pubspec?.devDependencies ?? []),
      ...candidate.overrides,
    ];

    if (
      declarations.some(
        (declaration) => declaration.kind === 'sdk' && declaration.sdk === 'flutter',
      )
    ) {
      roots.add(membership.members.get(candidate)?.top ?? candidate);
    }
  }

  return roots;
}

type LockRead =
  | { readonly kind: 'none' }
  | { readonly kind: 'read'; readonly location: string; readonly lock: Lock }
  | { readonly kind: 'unread'; readonly location: string; readonly reason: string };

async function readLock(files: WorkspaceFiles, location: string): Promise<LockRead> {
  const text = await files.readText(location, MAX_LOCK_CHARACTERS);

  if (text === undefined) {
    return { kind: 'none' };
  }

  try {
    return { kind: 'read', location, lock: parseLock(text) };
  } catch (error) {
    return { kind: 'unread', location, reason: toErrorMessage(error) };
  }
}

function lockStatus(files: WorkspaceFiles, lock: LockRead): LockStatus {
  switch (lock.kind) {
    case 'none':
      return { kind: 'none' };
    case 'read':
      return { kind: 'read', relativePath: files.displayPath(lock.location) };
    case 'unread':
      return {
        kind: 'unread',
        reason: lock.reason,
        relativePath: files.displayPath(lock.location),
      };
  }
}

/**
 * Why a lock does not match what is declared, or undefined: a declaration it lacks, resolved from
 * another source or locked outside its constraint, and, for the lock beside the pubspec, a package
 * it records as direct that the pubspec no longer declares. pub has not resolved the pubspec as it
 * is, so `pub upgrade name` would also apply every pending edit.
 */
function staleReason(
  packages: readonly DependencyReference[],
  own: Lock | undefined,
  pubspec: Pubspec | undefined,
): string | undefined {
  const mismatched = packages
    .filter((reference) => reference.lockMismatch)
    .map((entry) => entry.name);
  const declared = new Set([
    ...(pubspec?.dependencies ?? []).map((declaration) => declaration.name),
    ...(pubspec?.devDependencies ?? []).map((declaration) => declaration.name),
  ]);
  const undeclared = own
    ? [...own.packages]
        .filter(
          ([name, entry]) =>
            (entry.dependency === 'direct main' || entry.dependency === 'direct dev') &&
            !declared.has(name),
        )
        .map(([name]) => name)
    : [];
  const parts = [
    ...(mismatched.length > 0 ? [`it does not record ${listNames(mismatched)} as declared`] : []),
    ...(undeclared.length > 0
      ? [
          `it still records ${listNames(undeclared)}, which no longer ${undeclared.length === 1 ? 'is' : 'are'} declared`,
        ]
      : []),
  ];

  return parts.length > 0
    ? `pubspec.lock does not match the pubspec: ${parts.join(', and ')}. Run pub get, or make a change that resolves the project again, before updating within a constraint.`
    : undefined;
}

function listNames(names: readonly string[]): string {
  const shown = names.slice(0, 5).join(', ');

  return names.length > 5 ? `${shown} and ${String(names.length - 5)} more` : shown;
}

/** Whether a locked version is one the declaration's constraint allows; undefined when unknown. */
function constraintAllows(constraint: string | undefined, version: string): boolean | undefined {
  const parsed = parseVersion(version);

  if (!parsed) {
    return undefined;
  }

  try {
    return allows(parseConstraint(constraint ?? 'any'), parsed);
  } catch {
    return undefined;
  }
}

interface ReferenceContext {
  readonly context: RouteContext;
  readonly declarations: Map<string, RepositoryRoute>;
  readonly hostedSources: Map<string, HostedSource>;
  readonly projectUri: string;
  readonly lock: Lock | undefined;
  readonly overrides: ReadonlyMap<string, string>;
  readonly routes: Map<string, Extract<Route, { kind: 'repository' }>[]>;
  /** The names of the packages of the same workspace, or of the lone package itself. */
  readonly siblings: ReadonlySet<string>;
}

const LOCK_SOURCE: Readonly<Record<Declaration['kind'], string | undefined>> = {
  git: 'git',
  hosted: 'hosted',
  invalid: undefined,
  path: 'path',
  sdk: 'sdk',
};

function references(pubspec: Pubspec, context: ReferenceContext): DependencyReference[] {
  return [
    ...pubspec.dependencies.map((declaration) => reference(declaration, 'dependencies', context)),
    ...pubspec.devDependencies.map((declaration) =>
      reference(declaration, 'dev_dependencies', context),
    ),
  ];
}

function reference(
  declaration: Declaration,
  section: DependencySection,
  {
    context,
    declarations,
    hostedSources,
    lock,
    overrides,
    projectUri,
    routes,
    siblings,
  }: ReferenceContext,
): DependencyReference {
  const entry: LockedPackage | undefined = lock?.packages.get(declaration.name);
  const override = overrides.get(declaration.name);
  const notes: string[] = [];
  let lockMismatch = false;
  // An override replaces the declaration, so the lock's entry is the override's and its version is
  // what is used; otherwise the entry must come from the source the declaration names.
  const matches =
    entry !== undefined &&
    (override !== undefined || entry.source === LOCK_SOURCE[declaration.kind]);

  if (override) {
    notes.push(override);
  }

  if (declaration.kind === 'invalid') {
    notes.push(declaration.reason);
  } else if (declaration.kind === 'path' && !entry && siblings.has(declaration.name)) {
    notes.push('Another package of this workspace.');
  } else if (lock && !entry) {
    lockMismatch = true;
    notes.push('pubspec.lock does not have it yet: pub has not resolved this declaration.');
  } else if (entry && !matches) {
    lockMismatch = true;
    notes.push(
      'pubspec.lock resolved it from another source than the pubspec names, so the lock is out of date.',
    );
  } else if (
    entry &&
    !override &&
    declaration.kind === 'hosted' &&
    constraintAllows(declaration.constraint, entry.version) === false
  ) {
    lockMismatch = true;
    notes.push(
      `pubspec.lock records ${entry.version}, which ${declaration.constraint} does not allow, so the lock is out of date.`,
    );
  }

  if (declaration.kind === 'hosted') {
    const normalized =
      declaration.hostedUrl === undefined ? undefined : normalizeHostedUrl(declaration.hostedUrl);

    hostedSources.set(
      declarationKey(projectUri, section, declaration.name),
      normalized === undefined
        ? { kind: 'default' }
        : normalized.kind === 'url'
          ? { kind: 'url', url: normalized.url }
          : { kind: 'refused', reason: normalized.reason },
    );
  }

  const route = routeOf(declaration, matches ? entry : undefined, context);

  if (route.kind === 'repository' && !override) {
    declarations.set(declarationKey(projectUri, section, declaration.name), route);

    const known = routes.get(declaration.name) ?? [];

    if (!known.some((item) => item.url === route.url && item.name === route.name)) {
      routes.set(declaration.name, [...known, route]);
    }
  }

  return {
    name: declaration.name,
    notes,
    overridden: override !== undefined,
    section,
    source: declaration.kind,
    ...('constraint' in declaration && declaration.constraint !== undefined
      ? { constraint: declaration.constraint }
      : {}),
    ...(matches ? { locked: entry.version } : {}),
    ...(lockMismatch ? { lockMismatch: true as const } : {}),
    ...(route.kind === 'repository' && !override ? { repository: route.host } : {}),
    ...(route.kind === 'unchecked'
      ? { skippedReason: route.reason }
      : override
        ? {
            skippedReason:
              'An overridden package is not looked up: the override decides its version.',
          }
        : {}),
    ...(declaration.kind === 'sdk' ? { sdk: declaration.sdk } : {}),
  };
}
