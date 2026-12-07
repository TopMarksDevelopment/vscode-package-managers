/**
 * Holds: packages the user keeps where they are. A held package is left out of Update all, Update
 * selected, its row's Update and Consolidate, in the projects it is held in. Installing a version
 * chosen in the details is not held back: that is an explicit choice.
 *
 * Holds live in the workspace's own storage (VS Code's `workspaceState`), one list per manager, so
 * they last across reloads, never touch a file in the repository and are not shared with a team.
 * Each is a project, by the URI the manager discovered it at, and a package, by the manager's own
 * canonical form of its name, so a hold is not slipped by writing the name differently.
 *
 * A hold is kept while its package is gone: removing a held package from a project and adding it
 * again later finds it held again. Holds whose project or package is gone are dropped only when
 * the store is full and a new hold needs the room (see `HoldStore.set`).
 */

import { namesInBrief } from '../text';
import { knownProjects } from './knownProjects';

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

interface HoldablePackage {
  readonly id: string;
  readonly installs: readonly HoldableInstall[];
}

type InstallOf<Package extends HoldablePackage> = Package['installs'][number];

/**
 * What a change to an install in one project also writes for another: the same key for projects of
 * one workspace, or one central version file. The project's own URI when it shares nothing.
 */
export type ShareGroup = (projectUri: string) => string;

/**
 * The finer form, for a manager whose shared writes are not per project: what a change to this
 * install could write (a Maven property, say, which can set other artifacts too), one key or
 * several. Installs that share a key move together.
 */
export type ShareKey<Install> = (id: string, install: Install) => string | readonly string[];

const ALONE: ShareGroup = (projectUri) => projectUri;

/** The share group of projects that share what `sharedBy` names (a lock's folder, say), if anything. */
export function projectShareGroup<Project extends { readonly uri: string }>(
  projects: readonly Project[],
  sharedBy: (project: Project) => string | undefined,
): ShareGroup {
  const groups = new Map(projects.map((project) => [project.uri, sharedBy(project)]));
  return (projectUri) => groups.get(projectUri) ?? projectUri;
}

/** The share group of projects that one workspace (a lock, a build list) joins. */
export function workspaceShareGroup(
  projects: readonly { readonly uri: string; readonly workspace?: { readonly uri: string } }[],
): ShareGroup {
  return projectShareGroup(projects, (project) => project.workspace?.uri);
}

type Hold = readonly [projectUri: string, canonicalName: string];

export class HoldStore {
  public constructor(
    private readonly storage: HoldStorage,
    /** The manager's canonical form of a package name (NuGet lower-cases, Python normalises). */
    public readonly canonical: (name: string) => string,
  ) {}

  /**
   * The canonical name, or none for a name the manager's rule refuses (Python's throws). Every
   * comparison goes through this, so a name the rule refuses is never held and never throws.
   */
  public canonicalOrUndefined(name: string): string | undefined {
    try {
      return this.canonical(name);
    } catch {
      return undefined;
    }
  }

  public isHeld(projectUri: string, name: string): boolean {
    const canonicalName = this.canonicalOrUndefined(name);

    if (canonicalName === undefined) {
      return false;
    }

    const key = holdKey(projectUri, canonicalName);
    return this.read().some((hold) => holdKey(hold[0], hold[1]) === key);
  }

  /**
   * Holds or releases a package in the given projects. Returns why it was refused, when it was: a
   * project URI or name past its limit, or a new hold past the store's limit once holds `stale`
   * says are gone (an unknown project, a package no longer there) are dropped. A release always
   * succeeds.
   */
  public async set(
    projectUris: readonly string[],
    name: string,
    held: boolean,
    stale: (projectUri: string, canonicalName: string) => boolean = () => false,
  ): Promise<string | undefined> {
    const packageName = this.canonicalOrUndefined(name);
    const uris = [...new Set(projectUris)];

    if (packageName === undefined) {
      return 'That package cannot be held.';
    }

    if (
      held &&
      (!validPart(packageName, MAX_NAME) || !uris.every((uri) => validPart(uri, MAX_URI)))
    ) {
      return 'That package cannot be held.';
    }

    const targets = new Set(uris.map((uri) => holdKey(uri, packageName)));
    let kept = this.read().filter((hold) => !targets.has(holdKey(hold[0], hold[1])));
    const added = held ? uris.map((uri): Hold => [uri, packageName]) : [];

    if (kept.length + added.length > MAX_HOLDS) {
      kept = kept.filter((hold) => !stale(hold[0], hold[1]));
    }

    if (kept.length + added.length > MAX_HOLDS) {
      return `At most ${MAX_HOLDS.toLocaleString('en-GB')} packages can be held in a workspace. Release some first.`;
    }

    await this.storage.update(HOLDS_KEY, [...kept, ...added]);
    return undefined;
  }

  /**
   * The packages with each held install marked, `here` or `shared` (see `HeldBy`), so the webview
   * shows the host's answer rather than working it out.
   */
  public mark<Package extends HoldablePackage>(
    packages: readonly Package[],
    group: ShareGroup = ALONE,
  ): Package[] {
    return this.markBy(packages, (id, install) =>
      holdKey(group(install.projectUri), this.canonicalOrUndefined(id) ?? id),
    );
  }

  /** `mark`, with what each install shares given per install rather than per project. */
  public markBy<Package extends HoldablePackage>(
    packages: readonly Package[],
    share: ShareKey<InstallOf<Package>>,
  ): Package[] {
    const keysOf = (id: string, install: InstallOf<Package>): readonly string[] => {
      const keys = share(id, install);
      return typeof keys === 'string' ? [keys] : keys;
    };

    return this.markByKeys(packages, keysOf);
  }

  private markByKeys<Package extends HoldablePackage>(
    packages: readonly Package[],
    keysOf: (id: string, install: InstallOf<Package>) => readonly string[],
  ): Package[] {
    const holds = new Set(this.read().map((hold) => holdKey(hold[0], hold[1])));

    if (holds.size === 0) {
      return [...packages];
    }

    const here = (id: string, install: InstallOf<Package>): boolean => {
      const canonicalName = this.canonicalOrUndefined(id);
      return canonicalName !== undefined && holds.has(holdKey(install.projectUri, canonicalName));
    };
    const heldShares = new Set(
      packages.flatMap((entry) =>
        entry.installs
          .filter((install) => here(entry.id, install))
          .flatMap((install) => keysOf(entry.id, install)),
      ),
    );

    if (heldShares.size === 0) {
      return [...packages];
    }

    return packages.map((entry) => {
      const marks = entry.installs.map((install): HeldBy | undefined =>
        here(entry.id, install)
          ? 'here'
          : keysOf(entry.id, install).some((key) => heldShares.has(key))
            ? 'shared'
            : undefined,
      );

      return marks.every((held) => held === undefined)
        ? entry
        : {
            ...entry,
            installs: entry.installs.map((install, index) => {
              const held = marks[index];
              return held ? { ...install, held } : install;
            }),
          };
    });
  }

  /**
   * The packages without their held installs, `shared` ones included, for planning a change a hold
   * blocks. A package whose every install is held is left out entirely, so no plan can name it.
   */
  public without<Package extends HoldablePackage>(
    packages: readonly Package[],
    group: ShareGroup = ALONE,
  ): Package[] {
    return this.mark(packages, group).flatMap((entry) => {
      const free = entry.installs.filter((install) => !install.held);
      return free.length === 0 ? [] : [{ ...entry, installs: free }];
    });
  }

  /**
   * What is stored, read as untrusted: anything of the wrong shape is dropped entry by entry, so a
   * damaged list loses only the damaged entries rather than every hold. Names are put in canonical
   * form again, so a hold stored before a rule changed still matches.
   */
  private read(): readonly Hold[] {
    const stored: unknown = this.storage.get<unknown>(HOLDS_KEY, []);

    if (!Array.isArray(stored)) {
      return [];
    }

    const seen = new Set<string>();

    return stored.slice(0, MAX_HOLDS).flatMap((entry: unknown): Hold[] => {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== 'string' ||
        typeof entry[1] !== 'string' ||
        !validPart(entry[0], MAX_URI) ||
        !validPart(entry[1], MAX_NAME)
      ) {
        return [];
      }

      const name = this.canonicalOrUndefined(entry[1]);

      if (name === undefined || !validPart(name, MAX_NAME)) {
        return [];
      }

      const hold: Hold = [entry[0], name];
      const key = holdKey(hold[0], hold[1]);

      if (seen.has(key)) {
        return [];
      }

      seen.add(key);
      return [hold];
    });
  }
}

/** A change the user chose for one package in some projects, which a hold does not stop. */
export interface ExplicitChange {
  readonly id: string;
  readonly projectUris: readonly string[];
}

/**
 * Watches held versions across a tool run. A hold keeps a package out of the changes chosen here,
 * but a tool that resolves a lock or a build list (Go's minimal version selection, `cargo`, `npm`,
 * `uv`, `pub`, `composer`) can still move one while it makes another change. Given the packages
 * marked before the run, the returned check says, after it, which held installs it moved, so the
 * user is told; nothing is undone.
 *
 * A project can declare a package more than once (Cargo's `[dependencies]` and
 * `[build-dependencies]`), so what is compared is the set of versions each project has of it. The
 * package and projects an explicit install names are not watched: moving them was the point.
 */
export function watchHeldVersions<
  Package extends {
    readonly id: string;
    readonly installs: readonly (HoldableInstall & { readonly projectName: string })[];
  },
>(
  marked: readonly Package[],
  versionOf: (install: InstallOf<Package>) => string | undefined,
  options: {
    readonly canonical?: (name: string) => string | undefined;
    readonly explicit?: ExplicitChange | undefined;
  } = {},
): (after: readonly Package[]) => string | undefined {
  const canonical = options.canonical ?? ((name: string) => name);
  const explicit = options.explicit;
  const chosen = new Set(
    explicit
      ? explicit.projectUris.map((uri) => holdKey(uri, canonical(explicit.id) ?? explicit.id))
      : [],
  );
  const versionsBy = (packages: readonly Package[], heldOnly: boolean) => {
    const found = new Map<string, { readonly name: string; readonly versions: Set<string> }>();

    for (const entry of packages) {
      for (const install of entry.installs) {
        const version = versionOf(install);
        const key = holdKey(install.projectUri, canonical(entry.id) ?? entry.id);

        if (version === undefined || (heldOnly && !install.held) || chosen.has(key)) {
          continue;
        }

        const record = found.get(key) ?? {
          name: `${entry.id} in ${install.projectName}`,
          versions: new Set<string>(),
        };
        record.versions.add(version);
        found.set(key, record);
      }
    }

    return found;
  };
  const before = versionsBy(marked, true);
  const listed = (versions: ReadonlySet<string>): string => [...versions].sort().join(' and ');

  return (after) => {
    const now = versionsBy(after, false);
    const moved = [...before].flatMap(([key, was]) => {
      const is = now.get(key);
      return is && listed(is.versions) !== listed(was.versions)
        ? [`${was.name}, ${listed(was.versions)} to ${listed(is.versions)}`]
        : [];
    });

    return moved.length === 0
      ? undefined
      : `Held, but moved by the package manager as it resolved this change: ${namesInBrief(moved, '; ')}. A hold keeps a package out of the changes chosen here, not out of what the tool resolves. Install the version you want from its details to set it back.`;
  };
}

/**
 * The host's handling of the webview's `setHold`: only for projects of the latest discovery, and a
 * new hold only where the host lists the package in each of them. When the store is full, holds on
 * projects or packages no longer listed make room first.
 */
export async function applyHold<Package extends HoldablePackage>(options: {
  readonly packages: readonly Package[];
  readonly projects: readonly { readonly uri: string }[];
  readonly request: {
    readonly held: boolean;
    readonly id: string;
    readonly projectUris: readonly string[];
  };
  readonly showError: (message: string) => void;
  readonly store: HoldStore;
}): Promise<void> {
  const { packages, request, showError, store } = options;
  const canonical = (name: string): string | undefined => store.canonicalOrUndefined(name);
  const projects = knownProjects(options.projects, request.projectUris, showError);

  if (!projects) {
    return;
  }

  const listed = new Set(
    packages.flatMap((entry) =>
      entry.installs.map((install) => holdKey(install.projectUri, canonical(entry.id) ?? '')),
    ),
  );
  const name = canonical(request.id);

  if (
    request.held &&
    (name === undefined || !projects.every((project) => listed.has(holdKey(project.uri, name))))
  ) {
    showError(`${request.id} is not in that project any more. Refresh and try again.`);
    return;
  }

  const refused = await store.set(
    projects.map((project) => project.uri),
    request.id,
    request.held,
    (projectUri, canonicalName) => !listed.has(holdKey(projectUri, canonicalName)),
  );

  if (refused) {
    showError(refused);
  }
}

/** Not empty, within its limit, and without the NUL that separates a hold's two parts. */
function validPart(text: string, max: number): boolean {
  return text.length > 0 && text.length <= max && !text.includes('\u0000');
}

function holdKey(projectUri: string, canonicalName: string): string {
  return `${projectUri}\u0000${canonicalName}`;
}
