import type { Invocation } from '../../../../src/family/extension/commandRunner';
import type { DependencyKind } from '../shared/model';
import {
  isValidCrateName,
  isValidRequirement,
  isValidTarget,
  isValidVersion,
} from '../shared/names';

/** The sections a dependency can be changed in; `workspace` is an entry no Cargo command edits. */
export type ChangeableKind = Exclude<DependencyKind, 'workspace'>;

/** Where an existing declaration is: its `[target.…]` table, and its key when it is renamed. */
export interface Placement {
  /** The key of a renamed dependency (`key = { package = "name" }`), passed as `--rename=key`. */
  readonly rename?: string;
  /** The `[target.…]` key, passed as `--target=key`, which Cargo matches exactly. */
  readonly target?: string;
}

export type CargoChange =
  | (Placement & {
      readonly kind: ChangeableKind;
      readonly name: string;
      readonly type: 'add';
      /** A concrete release. Cargo reads it as `^version`, so the requirement written is the caret. */
      readonly version: string;
    })
  | {
      /** The key the manifest uses, which is the name unless the dependency is renamed. */
      readonly key: string;
      readonly kind: ChangeableKind;
      readonly target?: string;
      readonly type: 'remove';
    }
  | (Placement & {
      readonly kind: ChangeableKind;
      readonly name: string;
      /** Written as it is, so it must be one of the few plain forms `isValidRequirement` accepts. */
      readonly requirement: string;
      readonly type: 'require';
    })
  | {
      /**
       * Writes `requirement` into the entry `key` of the root's `[workspace.dependencies]` (the
       * manager's own editor does, since no Cargo command can), then `cargo update --workspace`
       * brings the lock up to date: Cargo's documented way to do it after a requirement changed.
       */
      readonly key: string;
      readonly name: string;
      readonly requirement: string;
      readonly type: 'workspace';
    }
  | {
      /** Creates `Cargo.lock` for a project that has none; never run over one that exists. */
      readonly type: 'lockfile';
    }
  | {
      /** The version the lock has now, which tells Cargo which of several locked versions is meant. */
      readonly from: string;
      readonly name: string;
      readonly to: string;
      readonly type: 'lock';
    };

const SECTION_FLAGS: Readonly<Record<ChangeableKind, readonly string[]>> = {
  build: ['--build'],
  development: ['--dev'],
  runtime: [],
};

function assertName(name: string): void {
  if (!isValidCrateName(name)) {
    throw new Error(`"${name.slice(0, 64)}" is not a valid crate name.`);
  }
}

function assertVersion(version: string): void {
  if (!isValidVersion(version)) {
    throw new Error(`"${version.slice(0, 64)}" is not a valid version.`);
  }
}

function assertRequirement(requirement: string): void {
  if (!isValidRequirement(requirement)) {
    throw new Error(`"${requirement.slice(0, 64)}" is not a valid requirement.`);
  }
}

function sectionFlags(kind: ChangeableKind): readonly string[] {
  if (!Object.hasOwn(SECTION_FLAGS, kind)) {
    throw new Error(
      'A dependency can be changed in dependencies, dev-dependencies or build-dependencies; that is not a section.',
    );
  }

  return SECTION_FLAGS[kind];
}

/** `--target=` and `--rename=`, each checked again here, in the one form Cargo cannot read as two. */
function placementFlags(placement: Placement): string[] {
  const flags: string[] = [];

  if (placement.target !== undefined) {
    if (!isValidTarget(placement.target)) {
      throw new Error('That [target.…] table is not one this view passes to Cargo.');
    }

    flags.push(`--target=${placement.target}`);
  }

  if (placement.rename !== undefined) {
    assertName(placement.rename);
    flags.push(`--rename=${placement.rename}`);
  }

  return flags;
}

/**
 * The command for a change. Names and versions are checked again here, where they become
 * arguments, whatever validated them before. The dependency's section is always stated, and `--`
 * ends the options before the crate, so nothing after it could be read as a flag.
 */
export function buildInvocation(executable: string, change: CargoChange): Invocation {
  switch (change.type) {
    case 'add':
      assertName(change.name);
      assertVersion(change.version);
      return {
        args: [
          'add',
          ...sectionFlags(change.kind),
          ...placementFlags(change),
          '--',
          `${change.name}@${change.version}`,
        ],
        command: executable,
      };
    case 'remove':
      assertName(change.key);
      return {
        args: [
          'remove',
          ...sectionFlags(change.kind),
          ...placementFlags({ ...(change.target === undefined ? {} : { target: change.target }) }),
          '--',
          change.key,
        ],
        command: executable,
      };
    case 'require':
      assertName(change.name);
      assertRequirement(change.requirement);
      return {
        args: [
          'add',
          ...sectionFlags(change.kind),
          ...placementFlags(change),
          '--',
          `${change.name}@${change.requirement}`,
        ],
        command: executable,
      };
    case 'lockfile':
      return { args: ['generate-lockfile'], command: executable };
    case 'workspace':
      assertName(change.key);
      assertName(change.name);
      assertRequirement(change.requirement);
      return { args: ['update', '--workspace'], command: executable };
    case 'lock':
      assertName(change.name);
      assertVersion(change.from);
      assertVersion(change.to);
      return {
        args: ['update', '--package', `${change.name}@${change.from}`, '--precise', change.to],
        command: executable,
      };
  }
}
