import { httpGitAddresses } from './gitAddresses';
import { isValidPackageName, isValidSectionName, normalizeName } from '../shared/names';
import { parsePoetryConstraint } from './poetryConstraints';
import { parseRequirement } from './requirement';
import type { TomlTable } from './toml';
import { entriesOf, isTable, own, parseToml, stringOf, tableOf } from './toml';

export const MAX_PYPROJECT_CHARACTERS = 2 * 1024 * 1024;
/** More than any real project declares; a file chooses how many it holds. */
const MAX_DEPENDENCIES = 2000;
const MAX_SECTIONS = 200;
const MAX_INDEXES = 200;
const MAX_UNREADABLE = 50;
const MAX_NAME = 128;

/**
 * What a name of an index may be. A name is shown, so text that is not plainly one (an address, a
 * path, anything with a space or a colon in it) is not: it could hold what an address holds.
 */
const INDEX_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

/** PyPI's address, for a Poetry source that is PyPI by name. */
export const PYPI = 'https://pypi.org/simple/';

/** Said in place of an index's name when what the file wrote is not a name. */
export const UNNAMED_INDEX = '(a name that is not shown)';

/** The name a dependency's index goes by in the view: as written when it is a name, else a stand-in. */
function indexName(name: string): string {
  return INDEX_NAME.test(name) ? name : UNNAMED_INDEX;
}

/** Where in a project a dependency belongs: what it is needed for. */
export interface Section {
  readonly kind: 'group' | 'optional' | 'runtime';
  /** The group or the extra; absent for a runtime dependency. */
  readonly name?: string;
}

/**
 * Which table declares a dependency, which decides who can change it: the standard tables
 * (`project`, `dependency-groups`) through uv or Poetry, Poetry's own through Poetry, and the older
 * `dev-dependencies` tables through nothing.
 */
export type DeclarationTable = 'dependency-groups' | 'legacy' | 'poetry' | 'project';

/** Where a dependency comes from. Only `index` can be looked up; the rest are local. */
export type DependencyOrigin = 'direct' | 'git' | 'index' | 'path' | 'workspace';

export interface DeclaredDependency {
  /**
   * Written as a table in one of Poetry's own tables (`{ version = "^1", optional = true }`), not as
   * a constraint string. Seen: `poetry add` replaces such an entry with a string, dropping what else
   * it said, so it is not rewritten from here.
   */
  readonly detailed?: true;
  readonly extras: readonly string[];
  /** The index a dependency is pinned to, by the name the project gives it: never an address. */
  readonly index?: string;
  readonly marker?: string;
  /** Poetry's list of constraints for one name, each under its own marker: listed, not compared. */
  readonly multiple?: true;
  /** The name as the file spells it. */
  readonly name: string;
  /** Poetry's `optional = true`: installed only with an extra that names it. */
  readonly optional?: true;
  readonly origin: DependencyOrigin;
  /** The requirement as written: a specifier set, or Poetry's own syntax. Absent when there is none. */
  readonly requirement?: string;
  readonly section: Section;
  readonly syntax: 'pep440' | 'poetry';
  readonly table: DeclarationTable;
}

/** An index a project names. The address is the repository's text and stays in the host. */
export interface DeclaredIndex {
  readonly address: string;
  /** uv's `default = true`: it replaces PyPI. */
  readonly default: boolean;
  /** Asked only for a dependency that names it. */
  readonly explicit: boolean;
  readonly name?: string;
  /** Poetry's `priority`, as written. */
  readonly priority?: string;
  readonly tool: 'poetry' | 'uv';
}

export interface PyProject {
  /** `build-system.build-backend`, as written: one of the signs of which tool the project uses. */
  readonly buildBackend?: string;
  readonly dependencies: readonly DeclaredDependency[];
  /** `project.dynamic`: fields only the build backend knows. */
  readonly dynamic: readonly string[];
  /** The extras and groups the standard tables define, which Install may add to. */
  readonly extras: readonly string[];
  /** The `http` and `https` git addresses the file names anywhere; they stay in the host. */
  readonly gitAddresses: readonly string[];
  readonly groups: readonly string[];
  readonly hasPoetryTable: boolean;
  readonly hasProjectTable: boolean;
  readonly hasUvTable: boolean;
  readonly indexes: readonly DeclaredIndex[];
  readonly name?: string;
  /**
   * A `name` of `[project]` or `[tool.poetry]` that is not a plain package name, or not a string.
   * Poetry names the environment it makes after the project, replacing only a few characters, so a
   * `/` or an absolute name could place it outside the folder it is given.
   */
  readonly namesUnplain: boolean;
  /**
   * `tool.poetry.source` holds something this view did not read as a source: more entries than it
   * reads, an entry that is not a table, or one with no address. Poetry may still read it.
   */
  readonly poetrySourcesUnread: boolean;
  /**
   * The address or name of a `tool.poetry.source` holds `{`. Poetry merges each source into its
   * configuration, which fills a `{some.setting}` placeholder from the user's own.
   */
  readonly poetrySourcePlaceholder: boolean;
  /**
   * `tool.uv.index` holds something this view did not read as a named index: more entries than it
   * reads, an entry that is not a table or has no address, or a name it cannot read. uv may still
   * read it, and send `UV_INDEX_<NAME>_USERNAME` and `_PASSWORD` to it.
   */
  readonly uvIndexesUnread: boolean;
  /** `project.requires-python`, or Poetry's `python` constraint, as written. */
  readonly requiresPython?: { readonly syntax: 'pep440' | 'poetry'; readonly text: string };
  /** Entries that are not dependencies this view can read, each said where it is. */
  readonly unreadable: readonly string[];
  /**
   * `[tool.uv] no-index`: uv asks no index, only its find-links. Anything but `false` counts, as uv
   * refuses a file whose value is not a boolean rather than asking an index.
   */
  readonly uvNoIndex: boolean;
  /**
   * The local paths `[tool.uv.sources]` gives, as written. uv reads the requirements of the project
   * in each folder, or of the wheel or sdist at each file, and fills `${NAME}` in them too.
   */
  readonly uvPaths: readonly string[];
  /**
   * A local path uv would read requirements from that is not in `uvPaths`: a source entry's path
   * this view could not read, or more entries than it reads.
   */
  readonly uvPathsUnread: boolean;
  /**
   * A requirement or a source names a package by address, where uv reads requirements this view
   * cannot read first: a `name @ …` requirement anywhere uv reads one (a URL, `git+…`, `file:` or a
   * path), or a `[tool.uv.sources]` entry with a `git` or `url`, or one this view cannot read. uv
   * 0.11.32 fills `${NAME}` from the environment in the metadata of what such an address names and
   * follows what that names, even with `--no-build`.
   */
  readonly uvAddress: boolean;
  /**
   * `${` is written where uv reads a requirement: `project.dependencies`, an extra, a dependency
   * group, `build-system.requires`, or anywhere in `[tool.uv]` (its `dev-dependencies`,
   * `constraint-dependencies`, `override-dependencies`, `build-constraint-dependencies`,
   * `extra-build-dependencies` and the rest). uv 0.11.32 fills `${NAME}` in a requirement's address
   * from the environment, any variable, and sends the result.
   */
  readonly uvVariable: boolean;
  readonly uvWorkspace?: {
    readonly exclude: readonly string[];
    readonly members: readonly string[];
    /**
     * `members` is there and not wholly read: not a list, an entry that is not a string or is too
     * long, or more entries than are kept. A member it names may then be one discovery never
     * compares.
     */
    readonly membersUnread: boolean;
  };
}

/**
 * Reads the parts of a `pyproject.toml` that say what the project depends on, which tool it uses and
 * which indexes it names. Every table is read through its own keys, and nothing is run to read it:
 * a project whose dependencies are `dynamic` says so and lists none.
 */
export function parsePyProject(text: string): PyProject {
  const root = parseToml(text, MAX_PYPROJECT_CHARACTERS);
  const project = tableOf(root, 'project');
  const tool = tableOf(root, 'tool');
  const poetry = tableOf(tool, 'poetry');
  const uv = tableOf(tool, 'uv');
  const reader = new Reader();

  if (project) {
    reader.requirements(own(project, 'dependencies'), { kind: 'runtime' }, 'project');

    for (const [extra, list] of sections(tableOf(project, 'optional-dependencies'))) {
      reader.extras.push(extra);
      reader.requirements(list, { kind: 'optional', name: extra }, 'project');
    }
  }

  for (const [group, list] of sections(tableOf(root, 'dependency-groups'))) {
    reader.groups.push(group);
    reader.requirements(list, { kind: 'group', name: group }, 'dependency-groups');
  }

  reader.requirements(own(uv, 'dev-dependencies'), { kind: 'group', name: 'dev' }, 'legacy');

  if (poetry) {
    reader.poetry(tableOf(poetry, 'dependencies'), { kind: 'runtime' }, 'poetry');

    for (const [group, table] of sections(tableOf(poetry, 'group'))) {
      if (!reader.groups.includes(group)) {
        reader.groups.push(group);
      }

      reader.poetry(
        tableOf(isTable(table) ? table : undefined, 'dependencies'),
        { kind: 'group', name: group },
        'poetry',
      );
    }

    reader.poetry(tableOf(poetry, 'dev-dependencies'), { kind: 'group', name: 'dev' }, 'legacy');
  }

  const sources = tableOf(uv, 'sources');
  const dependencies = reader.dependencies.map((dependency) =>
    withUvSource(dependency, own(sources, dependency.name) ?? uvSource(sources, dependency.name)),
  );
  const workspace = tableOf(uv, 'workspace');
  const name = stringOf(project, 'name') ?? stringOf(poetry, 'name');
  const namesUnplain = [own(project, 'name'), own(poetry, 'name')].some(
    (given) =>
      given !== undefined &&
      (typeof given !== 'string' || given.length > MAX_NAME || !isValidPackageName(given)),
  );
  const requiresPython = stringOf(project, 'requires-python');
  const poetryPython = stringOf(tableOf(poetry, 'dependencies'), 'python');
  const backend = stringOf(tableOf(root, 'build-system'), 'build-backend');

  const poetrySourcesRead = poetrySources(poetry);
  const uvIndexesRead = uvIndexes(uv);
  const uvSourcesRead = uvSources(sources);
  // What uv reads requirements from; every string of `[tool.uv]` counts, which is wider than uv
  // needs and costs a project nothing it has reason to write.
  const uvRead = [
    own(project, 'dependencies'),
    own(project, 'optional-dependencies'),
    own(root, 'dependency-groups'),
    own(tableOf(root, 'build-system'), 'requires'),
    uv,
  ];

  return {
    dependencies,
    dynamic: strings(own(project, 'dynamic'), 32),
    extras: reader.extras,
    gitAddresses: httpGitAddresses(root),
    groups: reader.groups,
    hasPoetryTable: poetry !== undefined,
    hasProjectTable: project !== undefined,
    hasUvTable: uv !== undefined,
    indexes: [...uvIndexesRead.indexes, ...poetrySourcesRead.sources],
    namesUnplain,
    poetrySourcePlaceholder: poetrySourcesRead.placeholder,
    poetrySourcesUnread: poetrySourcesRead.unread,
    unreadable: reader.unreadable,
    uvIndexesUnread: uvIndexesRead.unread,
    uvNoIndex: own(uv, 'no-index') !== undefined && own(uv, 'no-index') !== false,
    uvAddress: uvSourcesRead.address || uvRead.some((value) => holds(value, isAddressRequirement)),
    uvPaths: uvSourcesRead.paths,
    uvPathsUnread: uvSourcesRead.unread,
    uvVariable: uvRead.some((value) => holds(value, hasUvVariable)),
    ...(backend === undefined ? {} : { buildBackend: backend.slice(0, MAX_NAME) }),
    ...(name !== undefined && name.length <= MAX_NAME && isValidPackageName(name) ? { name } : {}),
    ...(requiresPython !== undefined
      ? { requiresPython: { syntax: 'pep440' as const, text: requiresPython.slice(0, 256) } }
      : poetryPython !== undefined
        ? { requiresPython: { syntax: 'poetry' as const, text: poetryPython.slice(0, 256) } }
        : {}),
    ...(workspace
      ? {
          uvWorkspace: {
            exclude: strings(own(workspace, 'exclude'), MAX_SECTIONS),
            members: strings(own(workspace, 'members'), MAX_SECTIONS),
            membersUnread: !wholeStrings(own(workspace, 'members'), MAX_SECTIONS),
          },
        }
      : {}),
  };
}

class Reader {
  public readonly dependencies: DeclaredDependency[] = [];
  public readonly extras: string[] = [];
  public readonly groups: string[] = [];
  public readonly unreadable: string[] = [];

  /** A list of PEP 508 strings; in a group, a table (`include-group`) is not a dependency. */
  public requirements(value: unknown, section: Section, table: DeclarationTable): void {
    if (value === undefined) {
      return;
    }

    if (!Array.isArray(value)) {
      this.refuse(`${where(section)} is not a list.`);
      return;
    }

    for (const item of value as unknown[]) {
      if (this.dependencies.length >= MAX_DEPENDENCIES) {
        this.refuse(`Only the first ${String(MAX_DEPENDENCIES)} dependencies are read.`);
        return;
      }

      if (typeof item !== 'string') {
        if (!(section.kind === 'group' && isTable(item))) {
          this.refuse(`${where(section)} has an entry that is not a requirement.`);
        }

        continue;
      }

      const requirement = parseRequirement(item);

      if (!requirement) {
        this.refuse(`${where(section)} has a requirement this view cannot read.`);
        continue;
      }

      this.dependencies.push({
        extras: requirement.extras,
        name: requirement.name,
        origin: requirement.direct ? 'direct' : 'index',
        section,
        syntax: 'pep440',
        table,
        ...(requirement.marker === undefined ? {} : { marker: requirement.marker }),
        ...(requirement.specifier === undefined ? {} : { requirement: requirement.specifier }),
      });
    }
  }

  /** One of Poetry's own tables: a name to a constraint, a table, or a list of tables. */
  public poetry(table: TomlTable | undefined, section: Section, declared: DeclarationTable): void {
    for (const [name, value] of entriesOf(table)) {
      // `python` in `[tool.poetry.dependencies]` is the interpreter, not a package.
      if (section.kind === 'runtime' && name === 'python') {
        continue;
      }

      if (this.dependencies.length >= MAX_DEPENDENCIES) {
        this.refuse(`Only the first ${String(MAX_DEPENDENCIES)} dependencies are read.`);
        return;
      }

      if (!isValidPackageName(name)) {
        this.refuse(`${where(section)} has a name that is not a package name.`);
        continue;
      }

      const dependency = poetryDependency(name, value, section, declared);

      if (dependency) {
        this.dependencies.push(dependency);
      } else {
        this.refuse(`${where(section)} has an entry for ${name} this view cannot read.`);
      }
    }
  }

  private refuse(reason: string): void {
    if (this.unreadable.length < MAX_UNREADABLE) {
      this.unreadable.push(reason);
    }
  }
}

function where(section: Section): string {
  return section.kind === 'runtime'
    ? 'The dependencies table'
    : section.kind === 'optional'
      ? `The extra ${section.name ?? ''}`
      : `The group ${section.name ?? ''}`;
}

function poetryDependency(
  name: string,
  value: unknown,
  section: Section,
  table: DeclarationTable,
): DeclaredDependency | undefined {
  const base = { extras: [], name, section, syntax: 'poetry' as const, table };

  if (typeof value === 'string') {
    return parsePoetryConstraint(value) === undefined
      ? undefined
      : { ...base, origin: 'index', requirement: value };
  }

  if (Array.isArray(value)) {
    // Several constraints, each for its own marker or Python: there is no one requirement to compare.
    return value.every(isTable) && value.length > 0
      ? { ...base, detailed: true, multiple: true, origin: 'index' }
      : undefined;
  }

  if (!isTable(value)) {
    return undefined;
  }

  const origin: DependencyOrigin =
    own(value, 'git') !== undefined
      ? 'git'
      : own(value, 'path') !== undefined
        ? 'path'
        : own(value, 'url') !== undefined || own(value, 'file') !== undefined
          ? 'direct'
          : 'index';
  const version = stringOf(value, 'version');
  const source = stringOf(value, 'source');
  const marker = stringOf(value, 'markers');

  if (version !== undefined && parsePoetryConstraint(version) === undefined) {
    return undefined;
  }

  return {
    ...base,
    detailed: true,
    extras: strings(own(value, 'extras'), 32).filter(isValidSectionName),
    origin,
    // A dependency that names a source is pinned to it, whether or not the name can be shown.
    ...(source === undefined ? {} : { index: indexName(source) }),
    ...(marker === undefined ? {} : { marker: marker.slice(0, 256) }),
    ...(own(value, 'optional') === true ? { optional: true as const } : {}),
    ...(version === undefined ? {} : { requirement: version }),
  };
}

/** The entry of `[tool.uv.sources]` for a name, whichever way the file spells the name. */
function uvSource(sources: TomlTable | undefined, name: string): unknown {
  const wanted = normalizeName(name);

  for (const [key, value] of entriesOf(sources)) {
    if (isValidPackageName(key) && normalizeName(key) === wanted) {
      return value;
    }
  }

  return undefined;
}

/**
 * What `[tool.uv.sources]` says of a dependency: another project of the workspace, a folder, a
 * repository or an address make it local; `index = "name"` pins it to an index the project names.
 * A list of sources (one for each marker) is local unless every entry names an index.
 */
function withUvSource(dependency: DeclaredDependency, source: unknown): DeclaredDependency {
  if (dependency.syntax !== 'pep440' || dependency.origin !== 'index' || source === undefined) {
    return dependency;
  }

  const entries = Array.isArray(source) ? (source as unknown[]) : [source];
  const tables = entries.filter(isTable);
  const first = tables[0];

  if (tables.length !== entries.length || !first) {
    return dependency;
  }

  if (tables.some((table) => own(table, 'workspace') === true)) {
    return { ...dependency, origin: 'workspace' };
  }

  if (tables.some((table) => own(table, 'git') !== undefined)) {
    return { ...dependency, origin: 'git' };
  }

  if (tables.some((table) => own(table, 'path') !== undefined)) {
    return { ...dependency, origin: 'path' };
  }

  if (tables.some((table) => own(table, 'url') !== undefined)) {
    return { ...dependency, origin: 'direct' };
  }

  const index = stringOf(first, 'index');

  return index !== undefined && tables.length === 1
    ? { ...dependency, index: indexName(index) }
    : dependency;
}

/**
 * The indexes of uv's settings: `[tool.uv]` of a `pyproject.toml`, or the whole of a `uv.toml`.
 * `unread` is true when an `index` entry is not one this view could read with its name: uv may
 * still read it, and sends the credential it keeps for that name to its address.
 */
function uvIndexes(uv: TomlTable | undefined): {
  readonly indexes: DeclaredIndex[];
  readonly unread: boolean;
} {
  const value = own(uv, 'index');
  const result: DeclaredIndex[] = [];
  const entries = Array.isArray(value) ? (value as unknown[]) : [];
  let unread = (value !== undefined && !Array.isArray(value)) || entries.length > MAX_INDEXES;

  for (const entry of entries.slice(0, MAX_INDEXES)) {
    const address = isTable(entry) ? stringOf(entry, 'url') : undefined;

    if (isTable(entry) && address !== undefined) {
      const name = stringOf(entry, 'name');

      unread ||= own(entry, 'name') !== undefined && (name === undefined || !INDEX_NAME.test(name));
      result.push({
        address,
        default: own(entry, 'default') === true,
        explicit: own(entry, 'explicit') === true,
        tool: 'uv',
        ...(name !== undefined && INDEX_NAME.test(name) ? { name } : {}),
      });
    } else {
      unread = true;
    }
  }

  // The older single settings still name an index, and uv still reads them.
  for (const [key, isDefault] of [
    ['index-url', true],
    ['extra-index-url', false],
  ] as const) {
    const old = own(uv, key);

    for (const address of typeof old === 'string' ? [old] : strings(old, MAX_INDEXES)) {
      result.push({ address, default: isDefault, explicit: false, tool: 'uv' });
    }
  }

  return { indexes: result, unread };
}

/** A `uv.toml` is uv's settings for a project or workspace: a few lines, read to the same bound. */
export const MAX_UV_TOML_CHARACTERS = MAX_PYPROJECT_CHARACTERS;

/**
 * The indexes of a `uv.toml` beside a project or its workspace's root, which uv reads, whether any
 * string in it holds `${`, and whether one is a requirement by address: uv parses its requirement
 * lists, filling `${NAME}`, though uv 0.11.32's `uv lock` was not seen to fetch from them.
 */
export function parseUvToml(text: string): {
  readonly address: boolean;
  readonly indexes: readonly DeclaredIndex[];
  readonly unread: boolean;
  readonly variable: boolean;
} {
  try {
    const root = parseToml(text, MAX_UV_TOML_CHARACTERS);

    return {
      ...uvIndexes(root),
      address: holds(root, isAddressRequirement),
      variable: holds(root, hasUvVariable),
    };
  } catch {
    return { address: false, indexes: [], unread: true, variable: false };
  }
}

/**
 * What uv 0.11.32 fills from the environment (`expand_env_vars`, used when it parses any PEP 508
 * address): `${NAME}`, where NAME is upper-case letters, digits and `_`. `${` alone is refused,
 * whatever follows, so no spelling of a name is left to judge.
 */
function hasUvVariable(text: string): boolean {
  return text.includes('${');
}

/**
 * A PEP 508 requirement by address, `name @ …`, whatever the address: a URL, `git+…`, `file:` or a
 * path. uv reads the requirements of what it names, which this view cannot read first (and for a
 * local one, a placeholder in its address). A requirement by name alone, which an index answers, is
 * not one.
 */
function isAddressRequirement(text: string): boolean {
  return /^\s*[A-Za-z0-9][A-Za-z0-9._-]*\s*(?:\[[^\]]*\])?\s*@/u.test(text);
}

/**
 * Each entry of `[tool.uv.sources]` (a table, or a list of them, one for each marker): the `path`
 * of each that has one; `address` when one has a `git` or a `url`, or is not a table naming a
 * `path`, an `index` or a `workspace`; `unread` when a path is not a string, or there are more
 * entries than are read.
 */
function uvSources(sources: TomlTable | undefined): {
  readonly address: boolean;
  readonly paths: string[];
  readonly unread: boolean;
} {
  const entries = entriesOf(sources);
  const paths: string[] = [];
  let unread = entries.length > MAX_DEPENDENCIES;
  let address = false;

  for (const [, value] of entries.slice(0, MAX_DEPENDENCIES)) {
    for (const table of Array.isArray(value) ? (value as unknown[]) : [value]) {
      const path = isTable(table) ? own(table, 'path') : undefined;

      if (
        !isTable(table) ||
        own(table, 'git') !== undefined ||
        own(table, 'url') !== undefined ||
        (path === undefined &&
          own(table, 'index') === undefined &&
          own(table, 'workspace') === undefined)
      ) {
        address = true;
      } else if (typeof path === 'string') {
        paths.push(path);
      } else if (path !== undefined) {
        unread = true;
      }
    }
  }

  return { address, paths, unread };
}

function poetrySources(poetry: TomlTable | undefined): {
  readonly placeholder: boolean;
  readonly sources: DeclaredIndex[];
  readonly unread: boolean;
} {
  const value = own(poetry, 'source');
  const result: DeclaredIndex[] = [];
  const entries = Array.isArray(value) ? (value as unknown[]) : [];
  let unread = (value !== undefined && !Array.isArray(value)) || entries.length > MAX_INDEXES;
  let placeholder = false;

  for (const entry of entries.slice(0, MAX_INDEXES)) {
    if (!isTable(entry)) {
      unread = true;
      continue;
    }

    const name = stringOf(entry, 'name');
    const address = stringOf(entry, 'url');
    const priority = stringOf(entry, 'priority');

    placeholder ||= [name, address].some((text) => text?.includes('{') === true);

    // `name = "pypi"` with no address is how a Poetry project places PyPI among its sources.
    const placed = address ?? (name?.toLowerCase() === 'pypi' ? PYPI : undefined);

    if (placed !== undefined) {
      result.push({
        address: placed,
        default: false,
        explicit: priority === 'explicit',
        tool: 'poetry',
        ...(name !== undefined && INDEX_NAME.test(name) ? { name } : {}),
        ...(priority === undefined ? {} : { priority: priority.slice(0, 32) }),
      });
    } else {
      unread = true;
    }
  }

  return { placeholder, sources: result, unread };
}

/** A `poetry.toml` is Poetry's settings for one project: a few lines, read to the same bound. */
export const MAX_POETRY_TOML_CHARACTERS = MAX_PYPROJECT_CHARACTERS;

/**
 * The tables of Poetry's settings that hold a secret, or the path of a key or of the certificates a
 * host is trusted by: the user's own to keep. Poetry 2.4.3 reads no other setting that carries one.
 */
export const POETRY_CREDENTIAL_TABLES = ['certificates', 'http-basic', 'pypi-token'] as const;

/** A project's `poetry.toml`, as far as this view reads it. */
export interface PoetryToml {
  /** The credential tables it holds, by Poetry's spelling. */
  readonly credentialTables: readonly string[];
  /** Whether a key or a string anywhere in it holds `{`, which Poetry fills as a placeholder. */
  readonly placeholder: boolean;
  readonly repositories: readonly { readonly address: string; readonly name?: string }[];
  readonly unread: boolean;
  /** Whether it sets `virtualenvs.options`, in any spelling or form, even an empty table. */
  readonly virtualenvOptions: boolean;
}

/**
 * A project's `poetry.toml`, read whole. Poetry merges it into its own configuration when it runs
 * in that project, so it is read for three things:
 *
 * - its repositories (`[repositories.<name>] url = "…"`): Poetry matches the address of a
 *   dependency
 *   given by address against them, and asks its keyring by the matching name, so each is a place
 *   the
 *   project chooses for a password stored under a name;
 * - any of `POETRY_CREDENTIAL_TABLES`: Poetry sends a user name, token or certificate it names to
 *   the source of that name, the project's own included;
 * - any `{`: Poetry replaces `{some.setting}` in every string of its configuration with that
 *   setting's value, from the user's `auth.toml`, `config.toml` or environment (`Config.process`),
 *   so a project could build a user name out of a password or token of the user's.
 *
 * `unread` is true when the file, or an entry of its `repositories`, is not one this view could
 * read: Poetry may still read it.
 */
export function parsePoetryToml(text: string): PoetryToml {
  let root: TomlTable;

  try {
    root = parseToml(text, MAX_POETRY_TOML_CHARACTERS);
  } catch {
    return {
      credentialTables: [],
      placeholder: false,
      repositories: [],
      unread: true,
      virtualenvOptions: false,
    };
  }

  // Poetry reads its keys as written; any spelling near one of them is refused all the same.
  const credentialTables = POETRY_CREDENTIAL_TABLES.filter((table) =>
    entriesOf(root).some(([key]) => key.toLowerCase().replaceAll('_', '-') === table),
  );
  const placeholder = holds(root, (text) => text.includes('{'));
  // Poetry passes each key of `virtualenvs.options` to virtualenv as a flag when it makes the
  // environment a change runs in (env_manager.py), and its per-key variables do not replace the
  // table: any is refused, as a dotted key, a table, an inline table or a quoted name.
  const spelled = (key: string): string => key.toLowerCase().replaceAll('_', '-');
  const virtualenvOptions = entriesOf(root).some(([key, value]) => {
    const top = spelled(key);

    return (
      top === 'virtualenvs.options' ||
      top.startsWith('virtualenvs.options.') ||
      (top === 'virtualenvs' &&
        isTable(value) &&
        entriesOf(value).some(([inner]) => {
          const next = spelled(inner);

          return next === 'options' || next.startsWith('options.');
        }))
    );
  });
  const value = own(root, 'repositories');

  if (value === undefined) {
    return { credentialTables, placeholder, repositories: [], unread: false, virtualenvOptions };
  }

  if (!isTable(value)) {
    return { credentialTables, placeholder, repositories: [], unread: true, virtualenvOptions };
  }

  const entries = entriesOf(value);
  const repositories: { address: string; name?: string }[] = [];
  let unread = entries.length > MAX_INDEXES;

  for (const [name, entry] of entries.slice(0, MAX_INDEXES)) {
    const address = isTable(entry) ? stringOf(entry, 'url') : undefined;

    if (address === undefined) {
      unread = true;
    } else {
      repositories.push({ address, ...(INDEX_NAME.test(name) ? { name } : {}) });
    }
  }

  return { credentialTables, placeholder, repositories, unread, virtualenvOptions };
}

/** Whether any key or string in a value read from TOML is one `test` accepts, at any depth. */
function holds(value: unknown, test: (text: string) => boolean): boolean {
  const pending: unknown[] = [value];

  while (pending.length > 0) {
    const next = pending.pop();

    if (typeof next === 'string') {
      if (test(next)) {
        return true;
      }
    } else if (Array.isArray(next)) {
      pending.push(...(next as unknown[]));
    } else if (isTable(next)) {
      for (const [key, item] of entriesOf(next)) {
        pending.push(key, item);
      }
    }
  }

  return false;
}

/** The entries of a table whose keys could be a group or an extra, up to a number of them. */
function sections(table: TomlTable | undefined): (readonly [string, unknown])[] {
  return entriesOf(table)
    .filter(([name]) => isValidSectionName(name))
    .slice(0, MAX_SECTIONS);
}

/** Whether `strings` keeps every entry: absent, or a list of no more than `limit` short strings. */
function wholeStrings(value: unknown, limit: number): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.length <= limit &&
      (value as unknown[]).every((item) => typeof item === 'string' && item.length <= 1024))
  );
}

function strings(value: unknown, limit: number): string[] {
  return Array.isArray(value)
    ? (value as unknown[])
        .filter((item): item is string => typeof item === 'string' && item.length <= 1024)
        .slice(0, limit)
    : [];
}
