import type { LockStatus, Tool } from '../shared/model';
import type { DeclaredDependency } from './pyproject';

const LOCK_NAMES = { poetry: 'poetry.lock', uv: 'uv.lock' } as const;
const TOOL_NAMES = { poetry: 'Poetry', uv: 'uv' } as const;

/** What of a project decides whether anything in it can be changed. */
export interface GuardedProject {
  /** `project.dynamic` names dependencies, so only the build backend knows them. */
  readonly dynamicDependencies: boolean;
  readonly hasProjectTable: boolean;
  readonly lock: LockStatus;
  /**
   * A project's own files name a source or index this view could not read, by name or at all:
   * Poetry may send the password it keeps for that name to the source's address, and uv the
   * `UV_INDEX_<NAME>_` credential, and a name this view cannot read is one it cannot withhold.
   */
  readonly sourceUnread?: boolean;
  /**
   * Why Poetry is not run for the project at all, from its own files: `poetrySettingsReason` of
   * what they hold.
   */
  readonly poetrySettingsRefused?: string;
  /**
   * Why uv is not run for the project at all: `${` is written in a requirement uv would read for
   * it, which uv fills from the environment, or it reaches a local path this view has not read.
   */
  readonly uvVariablesRefused?: string;
  /**
   * Why uv is not run for the project at all: uv may read a file for it that this view did not
   * count (`uvConfigReason`).
   */
  readonly uvConfigRefused?: string;
  /** The tool the project shows it uses; with none, `toolReason` says why. */
  readonly tool?: Tool;
  readonly toolReason?: string;
}

/**
 * Said of a Poetry project with a source this view could not read. Poetry would send the password it
 * keeps for the source's name (in `auth.toml` or the environment) to the address the file gives it,
 * and only a name this view can read can be withheld, so Poetry is not run at all.
 */
export const SOURCE_UNREAD =
  'Its pyproject.toml or poetry.toml names a Poetry source this view could not read, so it cannot tell whether Poetry would send a password of yours to it, and nothing is changed here.';

/**
 * Said of a uv project with an index this view could not read, in its `pyproject.toml`, its
 * workspace root's or a `uv.toml` beside either. uv would send `UV_INDEX_<NAME>_USERNAME` and
 * `_PASSWORD` to the address the file gives that name, and only a name this view can read can be
 * withheld, so uv is not run at all.
 */
export const UV_INDEX_UNREAD =
  'Its pyproject.toml, its workspace’s or a uv.toml names a uv index this view could not read, so it cannot tell whether uv would send a user name or password of yours to it, and nothing is changed here.';

/**
 * Why Poetry is not run for a project because of what its own files hold, or undefined. Poetry
 * fills a `{some.setting}` placeholder in its configuration (the project's `poetry.toml`, and the
 * address of each source of its `pyproject.toml`) from the user's own configuration and
 * environment, and sends a user name, token or certificate a credential table names to the source
 * of that name. Either lets the project build what Poetry sends out of a secret of the user's, or
 * move a password onto another host, and a project has no reason to commit either, so the project
 * is refused rather than its settings judged one by one.
 */
export function poetrySettingsReason(found: {
  readonly credentialTables: readonly string[];
  /** A `[project]` or `[tool.poetry]` name that is not a plain package name. */
  readonly namesUnplain?: boolean;
  readonly placeholder: { readonly poetryToml: boolean; readonly pyproject: boolean };
  /** Whether its `poetry.toml` sets `virtualenvs.options`. */
  readonly virtualenvOptions?: boolean;
}): string | undefined {
  const where = [
    ...(found.placeholder.pyproject
      ? ['the address or name of a source in its pyproject.toml']
      : []),
    ...(found.placeholder.poetryToml ? ['its poetry.toml'] : []),
  ];

  if (where.length > 0) {
    return `A placeholder ({…}) is written in ${where.join(' and in ')}. Poetry fills one from your own Poetry configuration and environment, a password or token of yours included, and could send the result to a host the project names, so Poetry is not run for it and nothing is changed here.`;
  }

  if (found.credentialTables.length > 0) {
    const tables = found.credentialTables.map((table) => `[${table}]`).join(', ');

    return `Its poetry.toml sets ${tables}, which belong in your own Poetry configuration, not a project’s: Poetry would send the user name, token or certificate they name to the project’s sources, so Poetry is not run for it and nothing is changed here.`;
  }

  if (found.virtualenvOptions === true) {
    return 'Its poetry.toml sets [virtualenvs.options], which Poetry passes to virtualenv when it makes the environment a change runs in: the project could have it start or load a program of its choosing, so Poetry is not run for it and nothing is changed here.';
  }

  if (found.namesUnplain === true) {
    return 'Its pyproject.toml gives it a name that is not a plain package name (letters, digits, ".", "-" and "_"). Poetry names the environment it makes for a change after the project, so such a name could place it outside the folder this view gives Poetry; Poetry is not run for it and nothing is changed here.';
  }

  return undefined;
}

export const REQUIREMENTS_READ_ONLY =
  'A requirements file is never changed from here: pip has no command that edits one, and this view does not edit one itself.';

/**
 * Why nothing in a `pyproject.toml` project can be changed, or undefined. Every command either tool
 * would run writes the lock when there is none (seen with both), so a project without one is
 * refused rather than given a lock as a side effect of another click, and a lock this view cannot
 * read could not be checked after the change.
 */
export function projectBlockReason(project: GuardedProject): string | undefined {
  if (project.tool === undefined) {
    return `${project.toolReason ?? 'It shows no tool this view can run.'} Nothing is changed here.`;
  }

  if (project.dynamicDependencies) {
    return 'Its dependencies are dynamic: only its build backend knows them, and this view runs no build backend, so nothing is changed here.';
  }

  if (project.tool === 'poetry' && project.poetrySettingsRefused !== undefined) {
    return project.poetrySettingsRefused;
  }

  // First of uv's own: a file this view did not count may say anything the others are judged on.
  if (project.tool === 'uv' && project.uvConfigRefused !== undefined) {
    return project.uvConfigRefused;
  }

  if (project.tool === 'uv' && project.uvVariablesRefused !== undefined) {
    return project.uvVariablesRefused;
  }

  if (project.sourceUnread === true) {
    return project.tool === 'poetry' ? SOURCE_UNREAD : UV_INDEX_UNREAD;
  }

  if (project.tool === 'uv' && !project.hasProjectTable) {
    return 'It has a uv.lock but no [project] table, which is the only place uv declares a dependency, so nothing is changed here.';
  }

  const lock = LOCK_NAMES[project.tool];

  switch (project.lock.kind) {
    case 'none':
      return `No ${lock}: every ${TOOL_NAMES[project.tool]} command would create one, locking whatever the index answers at that moment, so nothing is changed here. Create one with Create ${lock} first.`;
    case 'unread':
      return `${project.lock.relativePath} could not be read (${project.lock.reason}), so the result of a change could not be checked.`;
    default:
      return undefined;
  }
}

/** Whether Create uv.lock or Create poetry.lock is offered: a tool, a lock it keeps, and none there. */
export function canCreateLock(project: GuardedProject): boolean {
  return (
    project.tool !== undefined &&
    project.lock.kind === 'none' &&
    !project.dynamicDependencies &&
    project.sourceUnread !== true &&
    (project.tool !== 'poetry' || project.poetrySettingsRefused === undefined) &&
    (project.tool !== 'uv' || project.uvVariablesRefused === undefined) &&
    (project.tool !== 'uv' || project.uvConfigRefused === undefined) &&
    (project.tool !== 'uv' || project.hasProjectTable)
  );
}

/**
 * Why a change that writes a declaration's requirement (Install over it, Update of a pin) is
 * refused, or undefined. Each is a case where the tool would change something other than the
 * version, each seen when running it:
 *
 * - uv does not replace a requirement that has a marker or extras: it adds a second line beside it;
 * - Poetry replaces one and drops its marker and extras, and replaces a table entry of its own with
 *   a plain string, dropping `optional`, `source` and whatever else the table said.
 */
export function requirementBlockReason(
  tool: Tool | undefined,
  dependency: DeclaredDependency,
): string | undefined {
  const where = tableBlockReason(tool, dependency);

  if (where !== undefined) {
    return where;
  }

  if (dependency.origin !== 'index') {
    return 'It does not come from an index, so there is no release to choose.';
  }

  if (dependency.multiple) {
    return 'It has several constraints, each for its own marker: change them in pyproject.toml.';
  }

  if (dependency.detailed) {
    return 'It is written as a table in pyproject.toml, and Poetry would replace the table with a version alone: change it there.';
  }

  if (dependency.marker !== undefined || dependency.extras.length > 0) {
    return tool === 'uv'
      ? 'It has a marker or extras, and uv would add a second line beside it instead of changing it: change it in pyproject.toml.'
      : 'It has a marker or extras, and Poetry would drop them when it writes the new version: change it in pyproject.toml.';
  }

  return undefined;
}

/**
 * Why a declaration cannot be removed, or undefined. `siblings` is every declaration of the same
 * name in the project, this one included: Poetry removes a name from the project's own
 * dependencies and from every group at once (seen), so the one is not removed while another stands.
 */
export function removeBlockReason(
  tool: Tool | undefined,
  dependency: DeclaredDependency,
  siblings: readonly DeclaredDependency[],
): string | undefined {
  const where = tableBlockReason(tool, dependency);

  if (where !== undefined) {
    return where;
  }

  if (tool !== 'poetry') {
    return undefined;
  }

  if (dependency.section.kind === 'optional') {
    return 'Poetry has no command that removes a dependency from an extra: remove it in pyproject.toml.';
  }

  if (
    dependency.section.kind === 'runtime' &&
    siblings.some((sibling) => sibling.section.kind === 'group')
  ) {
    return 'A group declares it too, and Poetry would remove it from every group as well: remove it in pyproject.toml.';
  }

  return undefined;
}

/** Why the table a declaration is in is one the project's tool does not write, or undefined. */
function tableBlockReason(
  tool: Tool | undefined,
  dependency: DeclaredDependency,
): string | undefined {
  if (dependency.table === 'legacy') {
    return 'It is declared in an older dev-dependencies table, which this view does not change: move it to a dependency group, or change it in pyproject.toml.';
  }

  if (dependency.table === 'poetry' && tool === 'uv') {
    return 'It is declared in one of Poetry’s own tables, which uv does not change.';
  }

  return undefined;
}

/**
 * The projects, with a tool that was looked for and cannot be run said where a change is offered:
 * a project whose tool is missing or too old cannot be changed, and gets no lock created either.
 * A project that is blocked for a reason of its own keeps that reason, which is the one to fix
 * first, unless the reason is only the lock that the missing tool would have to create.
 */
export function withToolStatus<
  P extends {
    readonly canCreateLock?: true;
    readonly changeBlockedReason?: string;
    readonly tool?: Tool;
  },
>(projects: readonly P[], unavailable: Readonly<Partial<Record<Tool, string>>>): P[] {
  return projects.map((project) => {
    const reason = project.tool === undefined ? undefined : unavailable[project.tool];

    if (
      reason === undefined ||
      (project.changeBlockedReason !== undefined && !project.canCreateLock)
    ) {
      return project;
    }

    const { canCreateLock: _lock, ...rest } = project;

    return { ...rest, changeBlockedReason: reason } as P;
  });
}
