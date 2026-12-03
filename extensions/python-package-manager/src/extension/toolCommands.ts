import type { DependencySection, Tool } from '../shared/model';
import {
  isValidPackageName,
  isValidSectionName,
  isValidVersion,
  normalizeName,
} from '../shared/names';
import type { ToolInvocation } from './toolRunner';
import type { KeyringChoice } from './userConfig';

/**
 * What the manager asks a tool to do, each one command in one project:
 *
 * - `add`: declares a package at one version, as an exact pin, in a table of the project. A
 *   declaration of the same name in that table is replaced (seen with both tools, for a requirement
 *   with no marker and no extras);
 * - `remove`: removes every declaration of a name from one table;
 * - `lock`: moves one package in the lock, within what the requirements allow. uv is told the
 *   version; Poetry has no way to be told, and moves to the highest it allows;
 * - `lockfile`: creates the lock of a project that has none. Never run over one that exists.
 */
export type ToolChange =
  | {
      readonly name: string;
      readonly section: DependencySection;
      readonly type: 'add';
      readonly version: string;
    }
  | { readonly name: string; readonly section: DependencySection; readonly type: 'remove' }
  | { readonly name: string; readonly type: 'lock'; readonly version: string }
  | { readonly type: 'lockfile' };

/**
 * On every uv command: no build backend is run (a dependency with only an sdist, and a project
 * whose dependencies are dynamic, are refused by uv instead), no Python is downloaded, and the
 * keyring provider is said outright, whatever the workspace's `[tool.uv]` or `uv.toml` says. Seen:
 * each flag wins over the same setting in a workspace file.
 *
 * The provider is `disabled` unless the user's own `useKeyring` setting is on, and then it is the
 * one the user's own configuration chose (`KeyringChoice`), never a project's: because it is always
 * passed, a project's `keyring-provider` is never the one in force.
 */
export function uvBoundary(keyring: KeyringChoice['uv'] = 'disabled'): readonly string[] {
  return [
    '--no-build',
    '--no-python-downloads',
    '--keyring-provider',
    keyring === 'subprocess' ? 'subprocess' : 'disabled',
  ];
}

/**
 * On every Poetry command: it never waits for an answer, and it loads no plugin. Seen with Poetry
 * 2.4.3: without `--no-plugins`, `poetry lock` loads every plugin whose entry point it finds under
 * the project's `.poetry/plugins/` (where a repository can commit one) and runs its code. The same
 * flag also leaves out the plugins the user installed into Poetry itself; that is the price, named
 * in the design.
 */
const POETRY_BOUNDARY = ['--no-interaction', '--no-plugins'] as const;

function assertName(name: string): void {
  if (!isValidPackageName(name)) {
    throw new Error(`"${name.slice(0, 64)}" is not a valid package name.`);
  }
}

function assertVersion(version: string): void {
  if (!isValidVersion(version)) {
    throw new Error(`"${version.slice(0, 64)}" is not a version in its normalised spelling.`);
  }
}

/**
 * The options that say which table a change is for. A group's or an extra's name is checked here,
 * where it becomes an argument: it starts with a letter or a digit, so it is never read as an option.
 */
function sectionFlags(section: DependencySection): readonly string[] {
  if (section.kind === 'runtime') {
    return [];
  }

  if (
    (section.kind !== 'group' && section.kind !== 'optional') ||
    section.name === undefined ||
    !isValidSectionName(section.name)
  ) {
    throw new Error('That is not a group or an extra a dependency can be changed in.');
  }

  return [section.kind === 'group' ? '--group' : '--optional', section.name];
}

/**
 * The command for a change. A name, a version and a section are checked again here, where they
 * become arguments, whatever validated them before, and `--` ends the options before the package:
 * seen, uv reads what follows that is not a requirement as a path, so the check is what keeps a
 * name from being one. `--no-sync` and `--lock` are what keep either tool from creating an
 * environment and installing into it.
 */
export function buildInvocation(
  tool: Tool,
  executable: string,
  change: ToolChange,
  keyring?: KeyringChoice,
): ToolInvocation {
  if (tool !== 'uv' && tool !== 'poetry') {
    throw new Error('That is not a tool this view runs.');
  }

  const args =
    tool === 'uv' ? uvArguments(change, uvBoundary(keyring?.uv)) : poetryArguments(change);

  return { args, command: executable, tool };
}

function uvArguments(change: ToolChange, boundary: readonly string[]): string[] {
  switch (change.type) {
    case 'add':
      assertName(change.name);
      assertVersion(change.version);
      return [
        'add',
        '--no-sync',
        ...boundary,
        ...sectionFlags(change.section),
        '--',
        `${change.name}==${change.version}`,
      ];
    case 'remove':
      assertName(change.name);
      return [
        'remove',
        '--no-sync',
        ...boundary,
        ...sectionFlags(change.section),
        '--',
        change.name,
      ];
    case 'lock':
      assertName(change.name);
      assertVersion(change.version);
      return [
        'lock',
        ...boundary,
        '--upgrade-package',
        `${normalizeName(change.name)}==${change.version}`,
      ];
    case 'lockfile':
      return ['lock', ...boundary];
  }
}

function poetryArguments(change: ToolChange): string[] {
  switch (change.type) {
    case 'add':
      assertName(change.name);
      assertVersion(change.version);
      return [
        'add',
        '--lock',
        ...POETRY_BOUNDARY,
        ...sectionFlags(change.section),
        '--',
        `${change.name}==${change.version}`,
      ];
    case 'remove':
      assertName(change.name);

      // Seen: Poetry has no option that removes a dependency from an extra. Without `--group` it
      // removes the name from the project's own dependencies and from every group (and
      // `--group main` finds nothing), so the plan sends a runtime removal only for a name that no
      // group declares.
      if (change.section.kind === 'optional') {
        throw new Error('Poetry has no command that removes a dependency from an extra.');
      }

      return [
        'remove',
        '--lock',
        ...POETRY_BOUNDARY,
        ...sectionFlags(change.section),
        '--',
        change.name,
      ];
    case 'lock':
      assertName(change.name);
      assertVersion(change.version);
      return ['update', '--lock', ...POETRY_BOUNDARY, '--', normalizeName(change.name)];
    case 'lockfile':
      return ['lock', ...POETRY_BOUNDARY];
  }
}
