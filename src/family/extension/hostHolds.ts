import type { ExplicitChange, HoldableInstall, HoldStore, ShareGroup, ShareKey } from './holds';
import { applyHold, watchHeldVersions } from './holds';

/**
 * One manager's holds, as its host uses them: `setHold` from the webview, the packages with their
 * holds marked for the view, the packages a bulk change may plan from, and the check after a tool
 * run that says when the tool moved a held package. Each manager says only where its packages and
 * projects come from, what a change shares, and which version a run is compared by.
 */

type HostPackage = {
  readonly id: string;
  readonly installs: readonly (HoldableInstall & { readonly projectName: string })[];
};

type InstallOf<Package extends HostPackage> = Package['installs'][number];

export interface ManagerHoldsHost<Package extends HostPackage> {
  /** The packages as the host lists them now, unmarked. */
  readonly packages: () => readonly Package[];
  /** The projects of the latest discovery. */
  readonly projects: () => readonly { readonly uri: string }[];
  /** What a change in one project also writes for another (see `ShareGroup`); none by default. */
  readonly shareGroup?: () => ShareGroup;
  /** The finer form, per install (see `ShareKey`); used instead of `shareGroup` when given. */
  readonly shareKey?: () => ShareKey<InstallOf<Package>>;
  /**
   * For a manager that works out sharing itself (Maven, by reading the workspace again with a
   * change made): whether a change to this install would move a held one. Marked `shared` when so.
   */
  readonly sharedBy?: (id: string, install: InstallOf<Package>) => boolean;
  /**
   * The version a tool run is checked by (see `watchHeldVersions`). Absent for a manager that runs
   * no tool that resolves, which edits only what it is asked to.
   */
  readonly versionOf?: (install: InstallOf<Package>) => string | undefined;
  readonly log: (message: string) => void;
  readonly showError: (message: string) => void;
  readonly showWarning: (message: string) => void;
}

export class ManagerHolds<Package extends HostPackage> {
  public constructor(
    public readonly store: HoldStore,
    private readonly host: ManagerHoldsHost<Package>,
  ) {}

  public isHeld(projectUri: string, name: string): boolean {
    return this.store.isHeld(projectUri, name);
  }

  /** The webview's `setHold` (see `applyHold`). */
  public set(request: {
    readonly held: boolean;
    readonly id: string;
    readonly projectUris: readonly string[];
  }): Promise<void> {
    return applyHold({
      packages: this.host.packages(),
      projects: this.host.projects(),
      request,
      showError: this.host.showError,
      store: this.store,
    });
  }

  /** The packages with each held install marked, for the view and for a plan that names holds. */
  public marked(packages: readonly Package[] = this.host.packages()): Package[] {
    const { shareGroup, shareKey, sharedBy } = this.host;
    const marked = shareKey
      ? this.store.markBy(packages, shareKey())
      : this.store.mark(packages, shareGroup?.());

    return sharedBy
      ? marked.map((entry) =>
          entry.installs.some((install) => !install.held && sharedBy(entry.id, install))
            ? {
                ...entry,
                installs: entry.installs.map((install) =>
                  !install.held && sharedBy(entry.id, install)
                    ? { ...install, held: 'shared' as const }
                    : install,
                ),
              }
            : entry,
        )
      : marked;
  }

  /**
   * The packages a bulk change (Update all, Update selected, a row's Update, Consolidate) may plan
   * from: without their held installs, here or shared, and without a package all of whose installs
   * are held.
   */
  public changeable(): Package[] {
    return this.marked().flatMap((entry) => {
      const free = entry.installs.filter((install) => !install.held);
      return free.length === 0 ? [] : [{ ...entry, installs: free }];
    });
  }

  /**
   * Call before a tool runs; call what it returns once the host has read the workspace again. It
   * warns, in a notification and the output, naming each held package the run moved, other than
   * those an explicit install chose.
   */
  public watch(explicit?: ExplicitChange): () => void {
    const versionOf = this.host.versionOf;

    if (!versionOf) {
      return () => undefined;
    }

    const moved = watchHeldVersions(this.marked(), versionOf, {
      canonical: (name) => this.store.canonicalOrUndefined(name),
      explicit,
    });

    return () => {
      const warning = moved(this.host.packages());

      if (warning) {
        this.host.log(warning);
        this.host.showWarning(warning);
      }
    };
  }
}
