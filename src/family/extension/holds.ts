/**
 * Holds: packages the user keeps where they are. A held package is left out of Update all, Update
 * selected, its row's Update and Consolidate, in the projects it is held in. Installing a version
 * chosen in the details is not held back: that is an explicit choice.
 *
 * Holds live in the workspace's own storage (VS Code's `workspaceState`), one list per manager, so
 * they last across reloads, never touch a file in the repository and are not shared with a team.
 * Each is a project, by the URI the manager discovered it at, and a package, by the manager's own
 * canonical form of its name, so a hold is not slipped by writing the name differently.
 */

/** The workspace storage a store reads and writes: VS Code's `Memento`, or a test's stand-in. */
export interface HoldStorage {
  get<T>(key: string, defaultValue: T): T;
  update(key: string, value: unknown): Thenable<void>;
}

export const HOLDS_KEY = 'heldPackages';

/** Past this many holds a new one is refused; a workspace that needs more is not one this serves. */
export const MAX_HOLDS = 1000;

const MAX_URI = 4096;
const MAX_NAME = 512;

/**
 * Where an install is held: `here`, by a hold on its own project; `shared`, by a hold on another
 * project that shares what a change would write (a workspace's lock, a central version file), so
 * changing this one would move the held one too.
 */
export type HeldBy = 'here' | 'shared';

/** The parts of an install that holding reads and marks. */
export interface HoldableInstall {
  readonly held?: HeldBy | undefined;
  readonly projectUri: string;
}

/**
 * What a change to an install in one project also writes for another: the same key for projects of
 * one workspace, or one central version file. The project's own URI when it shares nothing.
 */
export type ShareGroup = (projectUri: string) => string;

const ALONE: ShareGroup = (projectUri) => projectUri;

export class HoldStore {
  public constructor(
    private readonly storage: HoldStorage,
    /** The manager's canonical form of a package name (NuGet lower-cases, Python normalises). */
    private readonly canonical: (name: string) => string,
  ) {}

  public isHeld(projectUri: string, name: string): boolean {
    const key = holdKey(projectUri, this.canonical(name));
    return this.read().some((hold) => holdKey(hold[0], hold[1]) === key);
  }

  /**
   * Holds or releases a package in the given projects. Returns why it was refused, when it was:
   * only a new hold past the limit is; a release always succeeds.
   */
  public async set(
    projectUris: readonly string[],
    name: string,
    held: boolean,
  ): Promise<string | undefined> {
    const packageName = this.canonical(name);
    const targets = new Set(projectUris.map((uri) => holdKey(uri, packageName)));
    const kept = this.read().filter((hold) => !targets.has(holdKey(hold[0], hold[1])));
    const next: (readonly [string, string])[] = held
      ? [...kept, ...[...new Set(projectUris)].map((uri): [string, string] => [uri, packageName])]
      : kept;

    if (next.length > MAX_HOLDS) {
      return `At most ${MAX_HOLDS.toLocaleString('en-GB')} packages can be held in a workspace. Release some first.`;
    }

    await this.storage.update(HOLDS_KEY, next);
    return undefined;
  }

  /**
   * The packages with each held install marked, `here` or `shared` (see `HeldBy`), so the webview
   * shows the host's answer rather than working it out.
   */
  public mark<
    Install extends HoldableInstall,
    Package extends { readonly id: string; readonly installs: readonly Install[] },
  >(packages: readonly Package[], group: ShareGroup = ALONE): Package[] {
    const holds = new Set(this.read().map((hold) => holdKey(hold[0], hold[1])));

    if (holds.size === 0) {
      return [...packages];
    }

    return packages.map((entry) => {
      const name = this.canonical(entry.id);
      const here = (install: Install): boolean => holds.has(holdKey(install.projectUri, name));
      const heldGroups = new Set(
        entry.installs.filter(here).map((install) => group(install.projectUri)),
      );

      if (heldGroups.size === 0) {
        return entry;
      }

      return {
        ...entry,
        installs: entry.installs.map((install) =>
          here(install)
            ? { ...install, held: 'here' }
            : heldGroups.has(group(install.projectUri))
              ? { ...install, held: 'shared' }
              : install,
        ),
      };
    });
  }

  /**
   * The packages without their held installs, `shared` ones included, for planning a change a hold
   * blocks. A package whose every install is held is left out entirely, so no plan can name it.
   */
  public without<
    Install extends HoldableInstall,
    Package extends { readonly id: string; readonly installs: readonly Install[] },
  >(packages: readonly Package[], group: ShareGroup = ALONE): Package[] {
    return this.mark(packages, group).flatMap((entry) => {
      const free = entry.installs.filter((install) => !install.held);
      return free.length === 0 ? [] : [{ ...entry, installs: free }];
    });
  }

  /**
   * What is stored, read as untrusted: anything of the wrong shape is dropped entry by entry, so a
   * damaged list loses only the damaged entries rather than every hold.
   */
  private read(): readonly (readonly [string, string])[] {
    const stored: unknown = this.storage.get<unknown>(HOLDS_KEY, []);

    if (!Array.isArray(stored)) {
      return [];
    }

    return stored
      .slice(0, MAX_HOLDS)
      .filter(
        (entry): entry is [string, string] =>
          Array.isArray(entry) &&
          entry.length === 2 &&
          typeof entry[0] === 'string' &&
          typeof entry[1] === 'string' &&
          entry[0].length > 0 &&
          entry[0].length <= MAX_URI &&
          entry[1].length > 0 &&
          entry[1].length <= MAX_NAME,
      );
  }
}

function holdKey(projectUri: string, canonicalName: string): string {
  return `${projectUri}\u0000${canonicalName}`;
}
