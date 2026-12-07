import type { NamedRepository } from './gitAddresses';
import { repositoriesMatchedByPath } from './gitAddresses';
import { withheldCredentials } from './toolEffects';
import { capProjects, MAX_PROJECTS } from '../../../../src/family/extension/projectCap';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import { formatCount } from '../../../../src/family/text';
import type {
  DependencyReference,
  DependencySection,
  LockStatus,
  ProjectSummary,
  Tool,
} from '../shared/model';
import { isValidPackageName, normalizeName } from '../shared/names';
import type { GuardedProject } from './changeGuards';
import {
  canCreateLock,
  poetrySettingsReason,
  projectBlockReason,
  removeBlockReason,
  REQUIREMENTS_READ_ONLY,
  requirementBlockReason,
} from './changeGuards';
import { IndexBook } from './indexes';
import { TrustedHosts } from './ownSettings';
import type { Lock, Locked } from './locks';
import { MAX_LOCK_CHARACTERS, parsePoetryLock, parseUvLock } from './locks';
import {
  memberPatternMatches,
  relativeFolder,
  uvExcludePatternMatches,
  windowsTrimmedPattern,
} from './memberPatterns';
import { parsePoetryConstraint } from './poetryConstraints';
import type { DeclaredDependency, PoetryToml, PyProject } from './pyproject';
import {
  MAX_POETRY_TOML_CHARACTERS,
  MAX_UV_TOML_CHARACTERS,
  MAX_PYPROJECT_CHARACTERS,
  parsePoetryToml,
  parseUvToml,
  parsePyProject,
  PYPI,
} from './pyproject';
import type { RequirementsFile } from './requirementsFile';
import { MAX_REQUIREMENTS_CHARACTERS, parseRequirementsFile } from './requirementsFile';
import { routeOf } from './routes';
import type { ProjectIndex, RouteContext } from './routes';
import { parseSpecifierSet, pinnedVersion } from './specifiers';
import type { ToolChoice } from './toolChoice';
import { chooseTool } from './toolChoice';
import type { UvReach, UvReachNode } from './uvVariables';
import { uvReach, uvReachReason } from './uvVariables';
import type { UserConfiguration } from './userConfig';
import { trimmedPatternReason, UvConfigCheck, uvConfigReason } from './uvConfig';
import { normalizeVersion } from './versions';

/**
 * The file access discovery needs. Locations are opaque strings (URIs in VS Code), so the logic
 * here is testable without a workspace. Reading never needs Python, a tool or a network.
 */
export interface WorkspaceFiles {
  displayPath(location: string): string;
  /**
   * Every `pyproject.toml` and requirements file outside the folders that are never a project's
   * own, every `pyvenv.cfg` (which marks an environment, whatever its folder is called) and every
   * `uv.toml`.
   */
  findFiles(): Promise<{
    readonly environments: readonly string[];
    readonly pyprojects: readonly string[];
    readonly requirements: readonly string[];
    readonly uvTomls: readonly string[];
  }>;
  /** Whether a location lies in one of the folders open in VS Code, by its name. */
  isInWorkspace(location: string): boolean;
  /** Whether a folder is at the location, a link to one included. */
  isFolder(location: string): Promise<boolean>;
  /**
   * What a folder holds, each by name and whether it is a folder (a link to one included); throws
   * when the folder cannot be read.
   */
  listFolder(folder: string): Promise<readonly FolderEntry[]>;
  /** Appends path segments, resolving `..`, so `join(file, '..')` is the file's folder. */
  join(location: string, ...segments: string[]): string;
  name(location: string): string;
  /**
   * The folder that holds a folder, on the disk, inside the workspace or above it; undefined at the
   * root of the disk.
   */
  parent(folder: string): string | undefined;
  /**
   * The location with every link on the way resolved, which a process started by another name may
   * or may not look above: on Windows uv looked above the name it was started in; undefined when
   * nothing is there.
   */
  realPath(location: string): Promise<string | undefined>;
  /** The text, read to no more than one character past `maxCharacters`; undefined when absent. */
  readText(location: string, maxCharacters: number): Promise<string | undefined>;
  /**
   * As `readText`, but throws when something is at the name that cannot be read (a folder, a link
   * to nothing, a file the user may not read): for a file whose absence and refusal differ.
   */
  readTextIfPresent(location: string, maxCharacters: number): Promise<string | undefined>;
}

export interface FolderEntry {
  readonly folder: boolean;
  readonly name: string;
}

export interface DiscoveryOptions {
  readonly trusted: boolean;
  /**
   * The hosts the user's own `trustedIndexHosts` setting lists, to which the user's credential may
   * go when a workspace file declares the index. Never a workspace's value.
   */
  readonly trustedHosts?: TrustedHosts;
  /** The indexes the user's own configuration names; nothing of the workspace's. */
  readonly user: UserConfiguration;
}

export interface Discovery {
  /** Every index the refresh found; it hands out keys and keeps the addresses. */
  readonly indexes: IndexBook;
  readonly projects: readonly ProjectSummary[];
  readonly warnings: readonly string[];
}

interface Candidate {
  readonly directory: string;
  readonly location: string;
  /** The project's own `poetry.toml`, as read; absent when there is none. */
  readonly poetryToml?: PoetryToml;
  readonly pyproject: PyProject;
}

type LockRead =
  | { readonly kind: 'none' }
  | { readonly kind: 'read'; readonly lock: Lock; readonly location: string }
  | { readonly kind: 'unread'; readonly location: string; readonly reason: string };

export async function discoverProjects(
  files: WorkspaceFiles,
  options: DiscoveryOptions,
): Promise<Discovery> {
  const found = await files.findFiles();
  // An environment holds manifests of what is installed in it, which are not the project's.
  const environments = found.environments.map((location) => `${files.join(location, '..')}/`);
  const outside = (location: string): boolean =>
    !environments.some((folder) => files.join(location).startsWith(folder));
  // Both kinds share one cap, as NuGet's three project files do: each is a project of its own, and
  // the view's messages name at most 1,000 projects, so a change across every project still fits.
  const capped = capProjects([...found.pyprojects, ...found.requirements].filter(outside), {
    kind: 'pyproject.toml and requirements files',
    pathOf: (location) => files.displayPath(location),
  });
  const isPyproject = new Set(found.pyprojects);
  const pyprojects = capped.read.filter((location) => isPyproject.has(location));
  const requirements = capped.read.filter((location) => !isPyproject.has(location));
  const uvTomls = new Set(
    found.uvTomls.filter(outside).map((location) => files.join(location, '..')),
  );
  const warnings: string[] = capped.warning === undefined ? [] : [capped.warning];
  const trustedHosts = options.trustedHosts ?? new TrustedHosts();
  const book = new IndexBook({ trusted: options.trusted, trustedHosts, user: options.user });

  const candidates: Candidate[] = [];

  for (const location of pyprojects) {
    const text = await files.readText(location, MAX_PYPROJECT_CHARACTERS);

    if (text === undefined) {
      continue;
    }

    try {
      const pyproject = parsePyProject(text);

      // A pyproject.toml that only configures a linter or a formatter is not a project.
      if (pyproject.hasProjectTable || pyproject.hasPoetryTable) {
        candidates.push({ directory: files.join(location, '..'), location, pyproject });
      }
    } catch (error) {
      warnings.push(
        `${files.displayPath(location)} is not a pyproject.toml this view can read: ${toErrorMessage(error)}`,
      );
    }
  }

  const { exhausted: workspacesExhausted, membership } = uvWorkspaces(candidates);
  // With the membership not finished, a uv project under any root is refused, by that root.
  const rootAbove = (candidate: Candidate): Candidate | undefined =>
    candidates
      .filter(
        (each) =>
          each.pyproject.uvWorkspace !== undefined &&
          relativeFolder(each.directory, candidate.directory) !== undefined,
      )
      .sort((left, right) => right.directory.length - left.directory.length)[0];
  // On Windows, a root with a pattern part that ends in a period or a space refuses every project
  // under it, nearest first, as uv may take members this view does not.
  const trimmedAbove = (
    candidate: Candidate,
  ): { readonly root: Candidate; readonly pattern: string } | undefined =>
    candidates
      .filter((each) => relativeFolder(each.directory, candidate.directory) !== undefined)
      .sort((left, right) => right.directory.length - left.directory.length)
      .map((root) => {
        const workspace = root.pyproject.uvWorkspace;
        const pattern =
          workspace === undefined
            ? undefined
            : windowsTrimmedPattern([...workspace.members, ...workspace.exclude]);

        return pattern === undefined ? undefined : { pattern, root };
      })
      .find((found) => found !== undefined);
  const locks = new Map<string, Promise<LockRead>>();
  const lockAt = (location: string, tool: Tool): Promise<LockRead> => {
    const known = locks.get(location) ?? readLock(files, location, tool);

    locks.set(location, known);
    return known;
  };
  const uvTomlReads = new Map<string, Promise<UvToml>>();
  const uvTomlAt = (directory: string): Promise<UvToml> | undefined => {
    if (!uvTomls.has(directory)) {
      return undefined;
    }

    const known = uvTomlReads.get(directory) ?? readUvToml(files, directory);

    uvTomlReads.set(directory, known);
    return known;
  };
  const settingsOf = new Map<string, readonly UvToml[]>();
  // The folders of the `uv.toml` files counted for each project, which the walk above a project
  // knows.
  const settingsFoldersOf = new Map<string, readonly string[]>();
  const uvConfig = new UvConfigCheck(files, {
    memberOf: (location) => membership.get(location)?.location,
    // A search that hit its limit may have missed a file uv reads.
    overflow: found.pyprojects.length > MAX_PROJECTS || found.uvTomls.length > MAX_PROJECTS,
    projects: candidates.map((candidate) => candidate.location),
  });

  for (const candidate of candidates) {
    const root = membership.get(candidate.location);
    // uv reads a `uv.toml` beside the project or its root, and one in a folder above when the
    // `pyproject.toml` has no `[tool.uv]` (seen): every one the workspace has there is counted.
    const folders = [candidate.directory, ...(root ? [root.directory] : [])].map((folder) =>
      files.join(folder),
    );
    const settingsFolders = [...uvTomls]
      .filter((folder) => {
        const above = `${files.join(folder)}/`;

        return folders.some((each) => `${each}/`.startsWith(above));
      })
      .sort();
    const uvSettings = (await Promise.all(settingsFolders.map(uvTomlAt))).filter(
      (read): read is UvToml => read !== undefined,
    );

    settingsOf.set(candidate.location, uvSettings);
    settingsFoldersOf.set(candidate.location, settingsFolders);
  }

  const reach = uvReach(
    candidates.map((candidate) =>
      reachNode(
        files,
        candidate,
        membership.get(candidate.location),
        settingsOf.get(candidate.location) ?? [],
      ),
    ),
  );
  const projects: ProjectSummary[] = [];

  for (const candidate of candidates) {
    const root = membership.get(candidate.location);
    const [uvLock, poetryLock] = await Promise.all([
      lockAt(files.join(root?.directory ?? candidate.directory, 'uv.lock'), 'uv'),
      lockAt(files.join(candidate.directory, 'poetry.lock'), 'poetry'),
    ]);
    // Past the budget the membership is half read, and a lock found through it, or the lack of one,
    // could decide the tool; so a project under any root is given none.
    const unfinishedRoot = workspacesExhausted ? rootAbove(candidate) : undefined;
    const trimmed = trimmedAbove(candidate);
    const choice: ToolChoice =
      trimmed !== undefined
        ? {
            reason: trimmedPatternReason(files.displayPath(trimmed.root.location), trimmed.pattern),
          }
        : unfinishedRoot !== undefined
          ? {
              reason: `Its uv workspace’s ${files.displayPath(unfinishedRoot.location)} lists its members in a way this view cannot follow: its patterns cost more to match than this view allows, so which workspace it is in, and so which tool and lock it uses, cannot be told.`,
            }
          : chooseTool({
              hasPoetryLock: poetryLock.kind !== 'none',
              hasPoetryTable: candidate.pyproject.hasPoetryTable,
              hasUvLock: uvLock.kind !== 'none',
              hasUvTable: candidate.pyproject.hasUvTable,
              inUvWorkspace: root !== undefined,
              ...(candidate.pyproject.buildBackend === undefined
                ? {}
                : { buildBackend: candidate.pyproject.buildBackend }),
            });
    // Looked for whether or not the workspace is trusted, like every other refusal. A project with
    // no tool is looked for too, for its lookups only: uv would read the same files if run there
    // (changes are refused for it anyway). Poetry reads none of uv's files.
    const unreadConfig =
      choice.tool === 'poetry'
        ? undefined
        : await uvConfig.unreadFor(
            candidate,
            root,
            (settingsFoldersOf.get(candidate.location) ?? []).map((folder) =>
              files.join(folder, 'uv.toml'),
            ),
          );

    projects.push(
      summarize(
        files,
        await withPoetryToml(files, candidate),
        root,
        choice,
        unreadConfig === undefined || choice.tool !== 'uv'
          ? undefined
          : uvConfigReason(unreadConfig),
        unreadConfig !== undefined,
        { poetry: poetryLock, uv: uvLock },
        (settingsFoldersOf.get(candidate.location) ?? []).length > 0,
        settingsOf.get(candidate.location) ?? [],
        reach.get(candidate.location),
        {
          book,
          ...(options.user.poetryRepositories === undefined
            ? {}
            : { poetryRepositories: options.user.poetryRepositories }),
          trusted: options.trusted,
          trustedHosts,
        },
      ),
    );
  }

  for (const location of requirements) {
    const text = await files.readText(location, MAX_REQUIREMENTS_CHARACTERS);

    if (text === undefined) {
      continue;
    }

    try {
      projects.push(
        summarizeRequirements(files, location, parseRequirementsFile(text), {
          book,
          trusted: options.trusted,
          trustedHosts,
        }),
      );
    } catch (error) {
      warnings.push(
        `${files.displayPath(location)} is not a requirements file this view can read: ${toErrorMessage(error)}`,
      );
    }
  }

  return { indexes: book, projects, warnings };
}

interface Routing {
  readonly book: IndexBook;
  /** The repositories the user's own Poetry configuration names. */
  readonly poetryRepositories?: readonly NamedRepository[];
  readonly trusted: boolean;
  readonly trustedHosts: TrustedHosts;
}

/**
 * The project's own `poetry.toml`, beside its `pyproject.toml`: the one file of settings Poetry
 * reads from the project (seen: one in a folder above it is not read). Read whole for every project,
 * as its lock alone can make Poetry its tool; one longer than the bound, or not TOML, counts as
 * unread.
 */
async function withPoetryToml(files: WorkspaceFiles, candidate: Candidate): Promise<Candidate> {
  const text = await files.readText(
    files.join(candidate.directory, 'poetry.toml'),
    MAX_POETRY_TOML_CHARACTERS,
  );

  return text === undefined ? candidate : { ...candidate, poetryToml: parsePoetryToml(text) };
}

type UvToml = ReturnType<typeof parseUvToml> & { readonly display: string };

/** A `uv.toml` the workspace has beside a project or its root; one too large to read is unread. */
async function readUvToml(files: WorkspaceFiles, directory: string): Promise<UvToml> {
  const location = files.join(directory, 'uv.toml');
  const text = await files.readText(location, MAX_UV_TOML_CHARACTERS);

  return {
    ...(text === undefined
      ? { address: false, indexes: [], unread: true, variable: false }
      : parseUvToml(text)),
    display: files.displayPath(location),
  };
}

/**
 * A project as `uvReach` walks it: where it writes `${`, or names a requirement or source by
 * address, in its `pyproject.toml` or a `uv.toml` uv reads for it, and the folders its
 * `[tool.uv.sources]` paths name.
 */
function reachNode(
  files: WorkspaceFiles,
  candidate: Candidate,
  root: Candidate | undefined,
  uvSettings: readonly UvToml[],
): UvReachNode {
  const variableIn = candidate.pyproject.uvVariable
    ? files.displayPath(candidate.location)
    : uvSettings.find((settings) => settings.variable)?.display;
  const addressIn = candidate.pyproject.uvAddress
    ? files.displayPath(candidate.location)
    : uvSettings.find((settings) => settings.address)?.display;

  return {
    directory: files.join(candidate.directory),
    key: candidate.location,
    paths: candidate.pyproject.uvPaths.map((written) =>
      localFolder(files, candidate.directory, written),
    ),
    pathsUnread: candidate.pyproject.uvPathsUnread,
    ...(root === undefined ? {} : { workspace: root.location }),
    ...(variableIn === undefined ? {} : { variableIn }),
    ...(addressIn === undefined ? {} : { addressIn }),
  };
}

/**
 * The folder a relative path of `[tool.uv.sources]` names from the project's own folder, or
 * undefined for an absolute or home-relative one, which this view does not follow outside the
 * workspace. A path to a file (a wheel or an sdist) names no project, so it is never found among
 * the projects read.
 */
function localFolder(
  files: WorkspaceFiles,
  directory: string,
  written: string,
): string | undefined {
  if (/^(?:[\\/~]|[A-Za-z]:)/u.test(written)) {
    return undefined;
  }

  return files.join(
    directory,
    ...written.split(/[\\/]+/u).filter((segment) => segment !== '' && segment !== '.'),
  );
}

/**
 * The named indexes a uv project's own files place on a host the user has not listed: the
 * `[[tool.uv.index]]` of its workspace root's `pyproject.toml` (which uv reads for every member),
 * of its own, and the `[[index]]` of a `uv.toml` beside either or in a folder above. uv sends the
 * user name and password of `UV_INDEX_<NAME>_USERNAME` and `_PASSWORD` to the address the file
 * gives that name (seen with uv 0.11.32), so it is run without them. An index with no name has no
 * such credential. `unread` is true when an index, or its name, could not be read: its name cannot
 * be withheld.
 */
function uvIndexesOutside(
  candidate: Candidate,
  root: Candidate | undefined,
  uvSettings: readonly UvToml[],
  trustedHosts: TrustedHosts,
): { readonly names: readonly string[]; readonly unread: boolean } {
  const pyprojects = [...new Set([root ?? candidate, candidate])].map((each) => each.pyproject);
  const names = [
    ...pyprojects.flatMap((pyproject) => pyproject.indexes.filter((index) => index.tool === 'uv')),
    ...uvSettings.flatMap((settings) => settings.indexes),
  ]
    .filter((index) => index.name !== undefined && !trustedHosts.hasAddress(index.address))
    .flatMap((index) => (index.name === undefined ? [] : [index.name]));

  return {
    names: [...new Set(names)].sort(),
    unread:
      pyprojects.some((pyproject) => pyproject.uvIndexesUnread) ||
      uvSettings.some((settings) => settings.unread),
  };
}

/**
 * The sources a Poetry project's own files name that the user has not listed the host of: each
 * `[[tool.poetry.source]]` of its `pyproject.toml`, and each `[repositories.<name>]` of its
 * `poetry.toml`. Poetry looks a password up by a source's *name* (in its keyring, `auth.toml` and
 * `POETRY_HTTP_BASIC_<NAME>_PASSWORD`) and sends it to the address the file gives that name (for a
 * repository of `poetry.toml`, whenever a dependency's address lies under the repository's), so the
 * file chooses where a stored password goes; the project's address wins over one the user's own
 * `config.toml` gives the same name (seen with Poetry 2.4.3). PyPI placed by its own name is not
 * one: its address is Poetry's, not the file's. Whether the workspace is trusted makes no
 * difference. `unread` is true when a source, or its name, could not be read: its name cannot be
 * withheld.
 */
function sourcesOutside(
  candidate: Candidate,
  trustedHosts: TrustedHosts,
): { readonly names: readonly string[]; readonly unread: boolean } {
  const { poetryToml, pyproject } = candidate;
  const outside = [
    ...pyproject.indexes.filter(
      (index) =>
        index.tool === 'poetry' &&
        !(index.address === PYPI && index.name?.toLowerCase() === 'pypi'),
    ),
    ...(poetryToml?.repositories ?? []),
  ].filter((index) => !trustedHosts.hasAddress(index.address));
  const names = outside.flatMap((index) => (index.name === undefined ? [] : [index.name]));

  return {
    names: [...new Set(names)].sort(),
    unread:
      names.length < outside.length || pyproject.poetrySourcesUnread || poetryToml?.unread === true,
  };
}

/**
 * Whether Poetry would fetch a git repository over http or https for the project, from its
 * `pyproject.toml` or its `poetry.lock`, and which repositories it would then send a password of:
 * Poetry matches a git address to a repository it knows by the path alone, from the user's own
 * configuration, the project's `poetry.toml` and its sources.
 */
function gitOverHttp(
  candidate: Candidate,
  lock: Lock | undefined,
  routing: Routing,
): { readonly withheld: readonly string[] } | undefined {
  const addresses = [...candidate.pyproject.gitAddresses, ...(lock?.gitAddresses ?? [])];

  if (addresses.length === 0) {
    return undefined;
  }

  const repositories: NamedRepository[] = [
    ...(routing.poetryRepositories ?? []),
    ...(candidate.poetryToml?.repositories ?? []).flatMap((repository) =>
      repository.name === undefined ? [] : [{ address: repository.address, name: repository.name }],
    ),
    ...candidate.pyproject.indexes.flatMap((index) =>
      index.tool === 'poetry' && index.name !== undefined
        ? [{ address: index.address, name: index.name }]
        : [],
    ),
  ];

  return { withheld: repositoriesMatchedByPath(addresses, repositories) };
}

/** The indexes a `pyproject.toml` names for one tool, each put to the book. */
function projectIndexes(
  files: WorkspaceFiles,
  owner: Candidate,
  tool: 'poetry' | 'uv',
  book: IndexBook,
): ProjectIndex[] {
  const origin = { display: files.displayPath(owner.location), uri: owner.location };

  return owner.pyproject.indexes
    .filter((index) => index.tool === tool)
    .map((index): ProjectIndex => {
      const supplemental = index.priority === 'supplemental';
      const kind =
        tool === 'uv'
          ? index.default
            ? 'Default index'
            : index.explicit
              ? 'Explicit index'
              : 'Index'
          : index.explicit
            ? 'Explicit source'
            : supplemental
              ? 'Supplemental source'
              : 'Primary source';

      return {
        declared: book.declare(
          {
            address: index.address,
            kind,
            tool,
            ...(index.name === undefined ? {} : { name: index.name }),
          },
          origin,
        ),
        default: index.default,
        explicit: index.explicit,
        supplemental,
        ...(index.name === undefined ? {} : { name: index.name }),
      };
    });
}

/**
 * Characters of matching roots' patterns against the projects under them, a pattern's length times
 * a folder's: 1,000 projects under 5 roots of 4 patterns of 20 characters, 40 deep, spend some 17
 * million; an ordinary workspace, well under a million.
 */
const MAX_WORKSPACE_MATCHING = 100_000_000;

/**
 * Which uv workspace root each project is a member of. As in uv, a root is a member of itself, and
 * a project belongs to the nearest root above it whose `members` name its folder and whose
 * `exclude` does not. Matching a pattern against a folder costs about its parts times the folder's,
 * and a repository chooses how many roots, patterns and parts there are, so the work is charged to
 * a budget; past it `exhausted` is true, the membership is not finished, and every uv project under
 * a root is refused rather than read with it.
 */
function uvWorkspaces(candidates: readonly Candidate[]): {
  readonly exhausted: boolean;
  readonly membership: Map<string, Candidate>;
} {
  const roots = candidates.filter((candidate) => candidate.pyproject.uvWorkspace !== undefined);
  const membership = new Map<string, Candidate>();
  // Matching a pattern against a folder costs at most their lengths' product, each plus one.
  const costOf = new Map(
    roots.map((root) => {
      const workspace = root.pyproject.uvWorkspace;
      const patterns = [...(workspace?.members ?? []), ...(workspace?.exclude ?? [])];

      return [root, patterns.reduce((sum, pattern) => sum + pattern.length + 1, 0)] as const;
    }),
  );
  let budget = MAX_WORKSPACE_MATCHING;

  for (const candidate of candidates) {
    let nearest: Candidate | undefined;

    for (const root of roots) {
      const relative = relativeFolder(root.directory, candidate.directory);
      const workspace = root.pyproject.uvWorkspace;

      budget -= 1;

      if (relative === undefined || !workspace) {
        if (budget < 0) {
          return { exhausted: true, membership };
        }

        continue;
      }

      budget -= (costOf.get(root) ?? 0) * (relative.length + 1);

      if (budget < 0) {
        return { exhausted: true, membership };
      }

      const included =
        relative === '' ||
        (workspace.members.some((pattern) => memberPatternMatches(pattern, relative)) &&
          !workspace.exclude.some((pattern) => uvExcludePatternMatches(pattern, relative)));

      if (included && (!nearest || root.directory.length > nearest.directory.length)) {
        nearest = root;
      }
    }

    if (nearest) {
      membership.set(candidate.location, nearest);
    }
  }

  return { exhausted: false, membership };
}

async function readLock(files: WorkspaceFiles, location: string, tool: Tool): Promise<LockRead> {
  const text = await files.readText(location, MAX_LOCK_CHARACTERS);

  if (text === undefined) {
    return { kind: 'none' };
  }

  try {
    return {
      kind: 'read',
      location,
      lock: tool === 'uv' ? parseUvLock(text) : parsePoetryLock(text),
    };
  } catch (error) {
    return { kind: 'unread', location, reason: toErrorMessage(error) };
  }
}

function summarize(
  files: WorkspaceFiles,
  candidate: Candidate,
  root: Candidate | undefined,
  choice: ToolChoice,
  uvConfigRefused: string | undefined,
  /** uv may read a file for it that discovery did not count, so it is not looked up. */
  uvConfigUncounted: boolean,
  locks: { readonly poetry: LockRead; readonly uv: LockRead },
  /** Whether uv reads a `uv.toml` for it: beside it, at its root or above (`settingsFoldersOf`). */
  hasUvToml: boolean,
  uvSettings: readonly UvToml[],
  reach: UvReach | undefined,
  routing: Routing,
): ProjectSummary {
  const { pyproject } = candidate;
  const read = choice.tool === undefined ? undefined : locks[choice.tool];
  const lock = read?.kind === 'read' ? read.lock : undefined;
  const lockRoot = choice.tool === 'uv' ? (root?.directory ?? candidate.directory) : '';
  // A project that shows no tool is read by the tool whose indexes it names, if it names any.
  const routedBy = choice.tool ?? pyproject.indexes[0]?.tool ?? 'pip';
  const context: RouteContext = {
    book: routing.book,
    // uv reads the indexes of the workspace's root for every member; Poetry has only the project.
    indexes:
      routedBy === 'pip'
        ? []
        : projectIndexes(
            files,
            routedBy === 'uv' ? (root ?? candidate) : candidate,
            routedBy,
            routing.book,
          ),
    // uv reads `no-index` from the workspace's root, as it does the indexes.
    ...(routedBy === 'uv' && (root ?? candidate).pyproject.uvNoIndex ? { noIndex: true } : {}),
    tool: routedBy,
    trusted: routing.trusted,
    // Every uv.toml the withholding counts, not only the one beside it or its root: a name sent
    // before trust would otherwise go to PyPI though uv would ask the index a uv.toml above names.
    uvToml: hasUvToml,
    // The refusal for a file uv may read that discovery did not count, above the opened folder too,
    // which the search never sees. Its names are not sent anywhere instead.
    ...(uvConfigUncounted ? { uvConfigUncounted: true } : {}),
    ...(read?.kind === 'read'
      ? { lock: { display: files.displayPath(read.location), uri: read.location } }
      : {}),
  };
  const name = pyproject.name ?? files.name(candidate.directory);
  const packages = pyproject.dependencies.map((dependency) =>
    referenceOf(
      dependency,
      choice.tool,
      pyproject.dependencies.filter(
        (other) => packageId(other.name) === packageId(dependency.name),
      ),
      lock?.locked(
        {
          path: relativeFolder(lockRoot, candidate.directory) ?? '',
          ...(pyproject.name === undefined ? {} : { name: pyproject.name }),
        },
        dependency.section,
        dependency.name,
      ),
      context,
    ),
  );
  const status: LockStatus =
    read === undefined || read.kind === 'none'
      ? { kind: 'none' }
      : read.kind === 'read'
        ? { kind: 'read', relativePath: files.displayPath(read.location) }
        : {
            kind: 'unread',
            reason: read.reason,
            relativePath: files.displayPath(read.location),
          };
  const dynamic = pyproject.dynamic.filter(
    (field) => field === 'dependencies' || field === 'optional-dependencies',
  );
  const requiresPython = requiresPythonOf(pyproject);
  const outside =
    choice.tool === 'poetry'
      ? sourcesOutside(candidate, routing.trustedHosts)
      : choice.tool === 'uv'
        ? uvIndexesOutside(candidate, root, uvSettings, routing.trustedHosts)
        : undefined;
  const refused =
    choice.tool === 'poetry'
      ? poetrySettingsReason({
          credentialTables: candidate.poetryToml?.credentialTables ?? [],
          namesUnplain: pyproject.namesUnplain,
          virtualenvOptions: candidate.poetryToml?.virtualenvOptions === true,
          placeholder: {
            poetryToml: candidate.poetryToml?.placeholder === true,
            pyproject: pyproject.poetrySourcePlaceholder,
          },
        })
      : undefined;
  const uvRefused = choice.tool === 'uv' && reach !== undefined ? uvReachReason(reach) : undefined;
  const guarded: GuardedProject = {
    dynamicDependencies: dynamic.length > 0,
    hasProjectTable: pyproject.hasProjectTable,
    lock: status,
    ...(outside?.unread === true ? { sourceUnread: true } : {}),
    ...(refused === undefined ? {} : { poetrySettingsRefused: refused }),
    ...(uvRefused === undefined ? {} : { uvVariablesRefused: uvRefused }),
    ...(uvConfigRefused === undefined ? {} : { uvConfigRefused }),
    ...(choice.tool === undefined ? { toolReason: choice.reason } : { tool: choice.tool }),
  };
  const blocked = projectBlockReason(guarded);
  const outsideSources = outside?.names ?? [];
  const git =
    choice.tool === 'poetry'
      ? gitOverHttp(candidate, read?.kind === 'read' ? read.lock : undefined, routing)
      : undefined;

  return {
    kind: 'pyproject',
    lock: status,
    name,
    notes: [
      choice.tool === undefined
        ? undefined
        : `Changes are made with ${choice.tool === 'uv' ? 'uv' : 'Poetry'}.`,
      ...pyproject.unreadable,
      choice.tool !== undefined && outsideSources.length > 0
        ? withheldCredentials(choice.tool, outsideSources)
        : undefined,
    ].filter((note): note is string => note !== undefined),
    packages,
    relativePath: files.displayPath(candidate.location),
    sections: sectionsOf(pyproject),
    uri: candidate.location,
    ...(blocked === undefined ? {} : { changeBlockedReason: blocked }),
    ...(canCreateLock(guarded) ? { canCreateLock: true as const } : {}),
    ...(requiresPython === undefined ? {} : { requiresPython }),
    ...(requiresPython !== undefined && pyproject.requiresPython?.syntax === 'poetry'
      ? { requiresPythonSyntax: 'poetry' as const }
      : {}),
    ...(outsideSources.length > 0 ? { sourcesOutsideTrustedHosts: outsideSources } : {}),
    ...(git === undefined ? {} : { gitOverHttp: git }),
    ...(choice.tool === undefined ? {} : { tool: choice.tool }),
    ...(root && root.location !== candidate.location
      ? {
          workspace: {
            name: root.pyproject.name ?? files.name(root.directory),
            uri: root.location,
          },
        }
      : {}),
  };
}

/** The project's `requires-python` when it is one this view can compare with. */
function requiresPythonOf(pyproject: PyProject): string | undefined {
  const declared = pyproject.requiresPython;

  if (!declared) {
    return undefined;
  }

  return (
    declared.syntax === 'pep440'
      ? parseSpecifierSet(declared.text) !== undefined
      : parsePoetryConstraint(declared.text) !== undefined
  )
    ? declared.text
    : undefined;
}

function sectionsOf(pyproject: PyProject): DependencySection[] {
  return [
    ...pyproject.groups.map((name): DependencySection => ({ kind: 'group', name })),
    ...pyproject.extras.map((name): DependencySection => ({ kind: 'optional', name })),
  ];
}

const ORIGIN_NOTES = {
  direct: 'It comes from an address the project names, not from an index.',
  git: 'It comes from a repository, not from an index.',
  path: 'It comes from a folder, not from an index.',
  workspace: 'It is another project of the workspace.',
} as const;

function referenceOf(
  dependency: DeclaredDependency,
  tool: Tool | undefined,
  siblings: readonly DeclaredDependency[],
  locked: Locked | undefined,
  context: RouteContext,
): DependencyReference {
  const requirementBlocked = requirementBlockReason(tool, dependency);
  const removeBlocked = removeBlockReason(tool, dependency, siblings);
  const local = dependency.origin !== 'index';
  const route = local
    ? undefined
    : routeOf(dependency, locked?.kind === 'locked' ? locked.source : undefined, context);
  const notes = [
    dependency.origin === 'index' ? undefined : ORIGIN_NOTES[dependency.origin],
    dependency.multiple
      ? 'It has several constraints, each for its own marker, so none is compared.'
      : undefined,
    dependency.marker === undefined ? undefined : `Only where ${dependency.marker}.`,
    extrasNote(dependency.extras),
    dependency.optional ? 'Optional: installed only with an extra that names it.' : undefined,
    locked?.kind === 'unknown' && !local ? locked.reason : undefined,
  ].filter((note): note is string => note !== undefined);

  return {
    name: dependency.name,
    pinned: isPinned(dependency),
    section: dependency.section,
    source: local ? 'local' : 'index',
    syntax: dependency.syntax,
    table: dependency.table,
    ...(locked?.kind === 'locked' && !local ? { baseline: locked.version } : {}),
    ...(dependency.index === undefined ? {} : { index: dependency.index }),
    ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
    ...(removeBlocked === undefined ? {} : { removeBlockedReason: removeBlocked }),
    ...(dependency.requirement === undefined ? {} : { requirement: dependency.requirement }),
    ...(requirementBlocked === undefined ? {} : { requirementBlockedReason: requirementBlocked }),
    ...(route?.kind === 'indexes' ? { route: route.route } : {}),
    ...(route?.kind === 'skipped' ? { skippedReason: route.reason } : {}),
  };
}

function extrasNote(extras: readonly string[]): string | undefined {
  return extras.length === 0
    ? undefined
    : `With the extra${extras.length === 1 ? '' : 's'} ${extras.join(', ')}.`;
}

/** Whether the requirement names exactly one version, in either syntax. */
function isPinned(dependency: DeclaredDependency): boolean {
  if (dependency.requirement === undefined || dependency.multiple) {
    return false;
  }

  if (dependency.syntax === 'pep440') {
    const set = parseSpecifierSet(dependency.requirement);
    return set !== undefined && pinnedVersion(set) !== undefined;
  }

  const [only, ...others] = parsePoetryConstraint(dependency.requirement) ?? [];

  return only !== undefined && others.length === 0 && pinnedVersion(only) !== undefined;
}

function summarizeRequirements(
  files: WorkspaceFiles,
  location: string,
  file: RequirementsFile,
  routing: Routing,
): ProjectSummary {
  const origin = { display: files.displayPath(location), uri: location };
  const declare = (address: string, isDefault: boolean): ProjectIndex => ({
    declared: routing.book.declare(
      { address, kind: isDefault ? 'Default index' : 'Extra index', tool: 'pip' },
      origin,
    ),
    default: isDefault,
    explicit: false,
    supplemental: false,
  });
  const context: RouteContext = {
    book: routing.book,
    indexes: [
      ...(file.indexUrl === undefined ? [] : [declare(file.indexUrl, true)]),
      ...file.extraIndexUrls.map((address) => declare(address, false)),
    ],
    noIndex: file.noIndex,
    tool: 'pip',
    trusted: routing.trusted,
    uvToml: false,
  };
  const packages = file.entries.map((entry): DependencyReference => {
    const set = entry.specifier === undefined ? [] : (parseSpecifierSet(entry.specifier) ?? []);
    const pin = pinnedVersion(set);
    // A pin is the one requirement that says which version `pip install -r` installs.
    const baseline = pin === undefined ? undefined : normalizeVersion(pin);
    const route = entry.direct
      ? undefined
      : file.indexUnknown === undefined
        ? routeOf({}, undefined, context)
        : {
            kind: 'skipped' as const,
            reason: `${file.indexUnknown.reason} So the index pip would ask is not known here, and nothing in the file is looked up: its names are not asked of PyPI in its place.`,
          };
    const notes = [
      entry.direct ? ORIGIN_NOTES.direct : undefined,
      entry.marker === undefined ? undefined : `Only where ${entry.marker}.`,
      extrasNote(entry.extras),
      entry.hashed ? 'pip checks what it downloads against the hashes on this line.' : undefined,
      !entry.direct && baseline === undefined
        ? 'It is not pinned to one version, and a requirements file has no lock, so no version is known.'
        : undefined,
    ].filter((note): note is string => note !== undefined);

    return {
      line: entry.line,
      name: entry.name,
      pinned: pin !== undefined,
      section: { kind: 'runtime' },
      source: entry.direct ? 'local' : 'index',
      syntax: 'pep440',
      table: 'requirements',
      ...(baseline === undefined || entry.direct ? {} : { baseline }),
      ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
      ...(entry.specifier === undefined ? {} : { requirement: entry.specifier }),
      ...(route?.kind === 'indexes' ? { route: route.route } : {}),
      ...(route?.kind === 'skipped' ? { skippedReason: route.reason } : {}),
    };
  });

  return {
    changeBlockedReason: REQUIREMENTS_READ_ONLY,
    kind: 'requirements',
    lock: { kind: 'none' },
    name: files.displayPath(location),
    notes: [
      file.includes > 0
        ? `${formatCount(file.includes, 'line')} with -r or -c ${file.includes === 1 ? 'names' : 'name'} another file, which is not followed.`
        : undefined,
      file.local > 0
        ? `${formatCount(file.local, 'line')} ${file.local === 1 ? 'is' : 'are'} a path, an address or an editable install, which ${file.local === 1 ? 'is' : 'are'} not listed.`
        : undefined,
      ...file.unreadable.map(({ line, reason }) => `Line ${String(line)}: ${reason}`),
    ].filter((note): note is string => note !== undefined),
    packages,
    relativePath: files.displayPath(location),
    sections: [],
    uri: location,
  };
}

/**
 * What a lookup of a dependency is filed under: the package, and the indexes it is asked of when
 * they are not simply PyPI, since one name on two routes is two questions with two answers.
 */
export function lookupKeyOf(reference: Pick<DependencyReference, 'name' | 'route'>): string {
  const id = packageId(reference.name);

  return reference.route === undefined ? id : `${id}@${reference.route}`;
}

/** The package and the route of a lookup key. */
export function splitLookupKey(key: string): { readonly id: string; readonly route?: string } {
  const at = key.indexOf('@');

  return at === -1 ? { id: key } : { id: key.slice(0, at), route: key.slice(at + 1) };
}

/** The normalised name a dependency is grouped by; a name that is not one groups by its own text. */
export function packageId(name: string): string {
  return isValidPackageName(name) ? normalizeName(name) : name;
}
