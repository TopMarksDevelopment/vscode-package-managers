import type { Invocation } from '../../../../src/family/extension/commandRunner';
import type { DependencyKind } from '../shared/model';
import type { RepositoryType } from '../shared/names';
import {
  isReservedRepositoryId,
  isValidConstraint,
  isValidPackageName,
  isValidRepositoryId,
  isValidVersion,
} from '../shared/names';
import { unsafeForCmd } from './composerRunner';
import { usableAddress } from './repositories';

interface RequireChange {
  readonly kind: DependencyKind;
  /** The project has no lock, so only the manifest changes. */
  readonly noUpdate: boolean;
  readonly type: 'require';
  readonly withDependencies?: boolean;
}

/** Written as given, so the constraint must be one of the few `isValidConstraint` accepts. */
export interface Requirement {
  readonly constraint: string;
  readonly name: string;
}

export type ComposerChange =
  | {
      readonly kind: DependencyKind;
      readonly name: string;
      readonly noUpdate: boolean;
      readonly type: 'remove';
    }
  | (RequireChange & {
      readonly name: string;
      /** A concrete release; the caret is added here, never by the caller. */
      readonly version: string;
    })
  | (RequireChange & Requirement)
  | (RequireChange & {
      /** Several packages of one section in one command, which Composer accepts or refuses whole. */
      readonly requirements: readonly Requirement[];
    })
  | {
      readonly names: readonly string[];
      readonly type: 'update';
      readonly withDependencies?: boolean;
    }
  | {
      /** Checked again, with `commandAddress`, where the command is built. */
      readonly address: string;
      readonly id: string;
      /** Absent means `composer`. */
      readonly repositoryType?: RepositoryType;
      readonly type: 'addRepository';
    }
  | {
      readonly id: string;
      /**
       * Where the entry sits (see `DeclaredRepository.position`), for a removal by place after one by
       * id changed nothing. Digits only: it is checked again where the command is built.
       */
      readonly position?: string;
      readonly type: 'removeRepository';
    }
  | { readonly off: boolean; readonly type: 'switchPackagist' };

const QUIET = ['--no-interaction', '--no-ansi', '--no-progress'];
/** `composer config` has no `--no-progress`, and refuses a command that passes it. */
const CONFIG_QUIET = ['--no-interaction', '--no-ansi'];

/**
 * The command for a change. Names and versions are checked again here, where they become arguments,
 * whatever validated them before. The dependency section is always stated: left out, `require`
 * moves a development dependency into `require`.
 */
export function buildInvocation(executable: string, change: ComposerChange): Invocation {
  if (change.type === 'addRepository' || change.type === 'removeRepository') {
    return repositoryInvocation(executable, change);
  }

  if (change.type === 'switchPackagist') {
    return {
      args: [
        'config',
        ...CONFIG_QUIET,
        ...(change.off
          ? ['repositories.packagist.org', 'false']
          : ['--unset', 'repositories.packagist.org']),
      ],
      command: executable,
    };
  }

  const moves = change.type !== 'remove' && change.withDependencies ? [MOVE_DEPENDENCIES] : [];

  if (change.type === 'update') {
    if (change.names.length === 0) {
      throw new Error(
        'An update needs at least one package; with none, Composer updates them all.',
      );
    }

    change.names.forEach(assertName);
    return { args: ['update', ...QUIET, ...moves, ...change.names], command: executable };
  }

  const section = change.kind === 'development' ? ['--dev'] : [];
  const manifestOnly = change.noUpdate ? ['--no-update'] : [];

  if (change.type === 'remove') {
    assertName(change.name);
    return {
      args: ['remove', ...section, ...QUIET, ...manifestOnly, change.name],
      command: executable,
    };
  }

  if (change.noUpdate && moves.length > 0) {
    throw new Error('A change that only edits the manifest has nothing to move.');
  }

  return {
    args: ['require', ...section, ...QUIET, ...manifestOnly, ...moves, ...requirementsOf(change)],
    command: executable,
  };
}

function repositoryInvocation(
  executable: string,
  change: Extract<ComposerChange, { type: 'addRepository' | 'removeRepository' }>,
): Invocation {
  if (!isValidRepositoryId(change.id)) {
    throw new Error(`"${change.id}" is not a valid repository id.`);
  }

  if (change.type === 'removeRepository') {
    if (change.position !== undefined && !/^\d{1,6}$/u.test(change.position)) {
      throw new Error('The place given for the repository is not one Composer is asked about.');
    }

    return {
      args: ['config', ...CONFIG_QUIET, '--unset', `repositories.${change.position ?? change.id}`],
      command: executable,
    };
  }

  if (isReservedRepositoryId(change.id)) {
    throw new Error(`"${change.id}" names Packagist, which a repository is not added under.`);
  }

  const type = change.repositoryType ?? 'composer';
  const address = commandAddress(change.address, type);

  if (!address.ok) {
    throw new Error(`The address was not used: ${address.reason}.`);
  }

  return {
    args: ['config', ...CONFIG_QUIET, `repositories.${change.id}`, type, address.href],
    command: executable,
  };
}

const MAX_ADDRESS = 2048;

/**
 * An address that may become a command argument, by the rule in the design's Sources section. A
 * reason never repeats the address: a refused one may be where someone pasted a credential.
 */
export function commandAddress(
  value: string,
  type: RepositoryType = 'composer',
): { readonly href: string; readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (value.length > MAX_ADDRESS) {
    return { ok: false, reason: 'its address is too long' };
  }

  const usable =
    type === 'vcs' ? vcsAddress(value) : type === 'path' ? folderOf(value) : composerAddress(value);

  if (!usable.ok) {
    return usable;
  }

  const { href } = usable;

  return unsafeForCmd(href)
    ? {
        ok: false,
        reason:
          'its address holds a character (a quote, %, !, &, |, < or >) that cannot be passed to Composer safely; edit composer.json instead',
      }
    : { href, ok: true };
}

type Addressed =
  { readonly href: string; readonly ok: true } | { readonly ok: false; readonly reason: string };

function composerAddress(value: string): Addressed {
  const usable = usableAddress(value);

  return usable.ok ? { href: usable.url.href, ok: true } : usable;
}

/** `git@host:owner/repo.git`: no password can be in it, and nothing in it can read as an option. */
const SCP_ADDRESS = /^[A-Za-z0-9_][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9.-]*:[A-Za-z0-9._~/-]+$/u;

/** A repository Composer reads with git: https or ssh, or the scp-like form, holding no password. */
function vcsAddress(value: string): Addressed {
  const text = value.trim();

  if (SCP_ADDRESS.test(text)) {
    return { href: text, ok: true };
  }

  let url: URL;

  try {
    url = new URL(text);
  } catch {
    return {
      ok: false,
      reason: 'its address is not a URL, or a git address such as git@host:owner/repo.git',
    };
  }

  if (url.protocol !== 'https:' && url.protocol !== 'ssh:') {
    return { ok: false, reason: 'its address is not https or ssh' };
  }

  // An ssh user name such as git is not a secret; anything else in front of the host is.
  if (url.password || (url.protocol === 'https:' && url.username)) {
    return {
      ok: false,
      reason: 'its address holds a user name or password, which belong in auth.json',
    };
  }

  return { href: url.href, ok: true };
}

const MAX_FOLDER = 512;
const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]+:\/\//u;

/** A folder, as typed: relative to the project or absolute, with `*` allowed. Composer reads it. */
function folderOf(value: string): Addressed {
  const text = value.trim();

  if (text === '') {
    return { ok: false, reason: 'it has no folder' };
  }

  if (text.length > MAX_FOLDER) {
    return { ok: false, reason: 'its folder is too long' };
  }

  if (text.startsWith('-')) {
    return { ok: false, reason: 'its folder starts with a hyphen, which would read as an option' };
  }

  if (URL_SCHEME.test(text)) {
    return { ok: false, reason: 'a path repository takes a folder, not a URL' };
  }

  // A backslash before the closing quote would escape it for the program the launcher starts.
  if (text.endsWith('\\')) {
    return { ok: false, reason: 'its folder ends in a backslash' };
  }

  return { href: text, ok: true };
}

/** Not `--with-all-dependencies`; see the design's account of a package held back. */
const MOVE_DEPENDENCIES = '--update-with-dependencies';

/** What a `require` names, each checked here where it becomes an argument. */
function requirementsOf(change: Extract<ComposerChange, { type: 'require' }>): string[] {
  if ('requirements' in change) {
    if (change.requirements.length === 0) {
      throw new Error('A require needs at least one package.');
    }

    return change.requirements.map(requirementOf);
  }

  if ('constraint' in change) {
    return [requirementOf(change)];
  }

  assertName(change.name);

  if (!isValidVersion(change.version)) {
    throw new Error(`"${change.version}" is not a valid version.`);
  }

  return [`${change.name}:^${change.version.replace(/^v/iu, '')}`];
}

function requirementOf(requirement: Requirement): string {
  assertName(requirement.name);

  if (!isValidConstraint(requirement.constraint)) {
    throw new Error(`"${requirement.constraint}" is not a valid constraint.`);
  }

  return `${requirement.name}:${requirement.constraint}`;
}

function assertName(name: string): void {
  if (!isValidPackageName(name)) {
    throw new Error(`"${name}" is not a valid package name.`);
  }
}
