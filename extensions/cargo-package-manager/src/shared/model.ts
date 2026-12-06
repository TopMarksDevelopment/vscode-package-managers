/**
 * Serializable view data computed by the extension host. The webview renders these values as-is
 * rather than re-deriving package rules, so every decision has a single owner. Nothing here is an
 * address: a `git` or `registry-index` URL, a registry's index and anything in `.cargo/config.toml`
 * stay in the host, because any of them can hold a user name and password.
 */

/**
 * `[dependencies]`, `[dev-dependencies]` and `[build-dependencies]`, and `workspace` for an entry of
 * a root's `[workspace.dependencies]`, which is a declaration members inherit and has no version of
 * its own in the lock.
 */
export type DependencyKind = 'build' | 'development' | 'runtime' | 'workspace';

/**
 * Where a dependency comes from. Only `registry` can be looked up or, later, updated; `path` and
 * `git` are local, listed and never offered an update, as Composer's path packages are.
 */
export type DependencySource = 'git' | 'path' | 'registry';

/** CVSS's names, with `medium` shown as `moderate`, and a missing or unreadable one as `unknown`. */
export type VulnerabilitySeverity = 'critical' | 'high' | 'low' | 'moderate' | 'unknown';

/** One advisory that affects a locked version: the records of a vulnerability joined into one. */
export interface PackageVulnerability {
  readonly advisoryUrl?: string;
  /** The ids the same vulnerability is also known by (`RUSTSEC-…` for a `GHSA-…`). */
  readonly aliases: readonly string[];
  readonly cve?: string;
  readonly id: string;
  readonly severity: VulnerabilitySeverity;
  readonly title?: string;
}

/**
 * A RustSec advisory that is not a vulnerability (`unmaintained`, `unsound`). It is shown and does not
 * count towards the banner, because nothing in it is a known way to attack the crate.
 */
export interface InformationalAdvisory {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly url?: string;
}

/**
 * How an update is made: `lock` moves the locked version within the declared requirement, and
 * `requirement` needs a new one. `unknown` is a requirement that cannot be read, which is left to a
 * lock-only update because that cannot rewrite it.
 */
export type UpdateRoute = 'lock' | 'requirement' | 'unknown';

/**
 * What the lookup of a crate found. A crate with a locked version is asked about in the background;
 * `notAsked` is one that was not (no lock to compare, or opened later), and says nothing about it;
 * `skipped` is a crate this version cannot ask about (another registry, a replaced crates.io, more
 * crates than it looks up), which is never the same as missing.
 */
export type LookupStatus = 'failed' | 'found' | 'notAsked' | 'notFound' | 'pending' | 'skipped';

/**
 * What aligning one crate's requirement across the projects that declare it comes to: `needed` has
 * the requirement they would all move to; `unavailable` is a crate left out, with the reason.
 */
export type Consolidation =
  | { readonly kind: 'needed'; readonly requirement: string }
  | { readonly kind: 'unavailable'; readonly reason: string };

/** What consolidating does to one install: moves it to a requirement, or holds it, with the reason. */
export type InstallConsolidation =
  | { readonly kind: 'hold'; readonly reason: string }
  | { readonly kind: 'move'; readonly requirement: string };

export interface DependencyReference {
  /** The version Cargo.lock recorded for this declaration, and only that. */
  readonly baseline?: string;
  /** Optional, and a `[features]` entry names it as `"dep:key"`, so `cargo add` changes only its line. */
  readonly featureNamed?: true;
  /** Inherited from `[workspace.dependencies]` (`name.workspace = true`). */
  readonly inherited: boolean;
  /** The key the manifest uses, which differs from `name` for a renamed dependency. */
  readonly key: string;
  readonly kind: DependencyKind;
  /** The real crate name: `package = "…"` when the dependency is renamed, else the key. */
  readonly name: string;
  /** Why the row has no baseline, or what else is true of it, phrased. */
  readonly note?: string;
  readonly optional: boolean;
  /** The requirement as written (`1.2`, `^0.3`, `=1.0.0`); absent for a path or git one without. */
  readonly requirement?: string;
  /** The name a `registry = "…"` key gives, which is a name and never an address. */
  readonly registry?: string;
  /**
   * Set when the registry is one the host can ask: an opaque id (a digest of its address) the host
   * turns back into the address. Never the address, which can hold a credential.
   */
  readonly registryId?: string;
  /** Why this crate is not asked about crates.io, when it is not. */
  readonly skippedReason?: string;
  readonly source: DependencySource;
  /** The `[target.…]` condition, as written (`cfg(windows)`), when the dependency is under one. */
  readonly target?: string;
}

export interface ProjectSummary {
  /**
   * The project has no `Cargo.lock`, so `cargo generate-lockfile` would create one rather than
   * change one. Never set for a lock that exists or could not be read: generating over it would
   * move every locked version.
   */
  readonly canCreateLock?: true;
  /**
   * Why nothing in this project can be changed through Cargo (no `Cargo.lock`, a lock that could not
   * be read, a virtual root), when that is so. Said where a change is offered, never left as a no-op.
   */
  readonly changeBlockedReason?: string;
  /** Which Cargo.lock the project's versions come from, or why there is none. */
  readonly lock: LockStatus;
  readonly name: string;
  /** What bears on reading the project: no lockfile, a lockfile this view does not read. */
  readonly notes: readonly string[];
  readonly packages: readonly DependencyReference[];
  readonly relativePath: string;
  /**
   * The `rust-version` the project declares (its own, or the workspace's it inherits), which decides
   * which versions of a crate it can take. Absent when it declares none, which is not "any".
   */
  readonly rustVersion?: string;
  readonly uri: string;
  /** The workspace the project is a member of, when it is one. */
  readonly workspace?: { readonly name: string; readonly uri: string };
}

export type LockStatus =
  | { readonly kind: 'none' }
  | { readonly kind: 'read'; readonly relativePath: string; readonly version: number }
  | { readonly kind: 'unread'; readonly reason: string; readonly relativePath: string };

/** The crate-wide facts a lookup found, phrased where they are shown. */
export interface CrateFacts {
  readonly description?: string;
  /** Every version the index marks yanked. */
  readonly yanked: readonly string[];
}

/**
 * A place crates come from, as the Sources tab shows it. Only the name, the kind and where it is are
 * kept, never the address, a token or a path outside the workspace: any of them can hold a credential.
 */
export interface RegistrySource {
  /** A workspace file that declares it, which Open shows; the user's own file has its own message. */
  readonly file?: { readonly uri: string };
  readonly key: string;
  readonly kind: string;
  readonly name: string;
  /** Where it is declared: a workspace path, "your own Cargo configuration", or "Built in". */
  readonly origin: string;
  /** The host of its address, or the folder of a local source. */
  readonly place?: string;
  /** A `credential-provider` or `credential-process` is named. This view never runs one to look up. */
  readonly providerSet: boolean;
  /** A token is set for it (the environment or the user's own file) and would be sent; never which. */
  readonly tokenSet: boolean;
  /** Whether lookups ask it; when not, `reason` says why. */
  readonly queried: boolean;
  readonly reason?: string;
  /** A registry a workspace file declares, which Remove can take out of that file. */
  readonly removable?: true;
  /** Why Remove is unavailable for a removable registry now: projects use it, or it replaces crates.io. */
  readonly removeBlockedReason?: string;
  /** crates.io only: the source that replaces it. */
  readonly replacedBy?: string;
  readonly role: 'default' | 'registry' | 'source';
  /** The projects whose dependencies name this registry. */
  readonly usedBy: readonly string[];
  readonly userFile?: true;
}

export interface PackageInstall {
  /** Held by the user, here or through a project sharing its lock (see `holds.ts`); bulk changes skip it. */
  readonly held?: 'here' | 'shared';
  readonly baseline?: string;
  /** The registry the declaration names, by name; absent for crates.io. */
  readonly registry?: string;
  readonly consolidation?: InstallConsolidation;
  /** Why removing this declaration is refused, when it is. */
  readonly removeBlockedReason?: string;
  /** Why a change that writes this declaration's requirement is refused, when it is. */
  readonly requirementBlockedReason?: string;
  /**
   * The requirement is the workspace's (`[workspace.dependencies]`, its own row or inherited), so a
   * change to it edits that entry in the root, for every member that inherits it. Only set when the
   * entry can be changed; `requirementBlockedReason` says why not otherwise.
   */
  readonly workspaceEntry?: { readonly key: string; readonly rootUri: string };
  readonly inherited: boolean;
  readonly key: string;
  readonly kind: DependencyKind;
  readonly note?: string;
  readonly optional: boolean;
  readonly projectName: string;
  readonly projectUri: string;
  readonly requirement?: string;
  readonly source: DependencySource;
  readonly target?: string;
  /**
   * Why no update could be looked for, so none is offered and none is ruled out: no lock, a crate
   * crates.io was not asked about, or an answer that failed. Never read as "up to date".
   */
  readonly updateGap?: string;
  /**
   * The newest version that is newer than the baseline, may be offered (not yanked, a pre-release
   * only when asked for, within the project's `rust-version`), and whether or not the requirement
   * allows it.
   */
  readonly updateVersion?: string;
  /** What to know before the update is made, for example that it needs a new requirement. */
  readonly updateNote?: string;
  readonly updateRoute?: UpdateRoute;
  /** Where the lock alone can move, when the update itself needs a new requirement. */
  readonly lockUpdateVersion?: string;
  /** A newer version that was left out because it needs a newer Rust than the project declares. */
  readonly heldBack?: string;
  /** Informational advisories for the baseline: shown, never counted as vulnerabilities. */
  readonly informational: readonly InformationalAdvisory[];
  /** The baseline is a version the index marks yanked. */
  readonly yanked: boolean;
  /** The advisories that affect the baseline, which is the locked version and only that. */
  readonly vulnerabilities: readonly PackageVulnerability[];
  /**
   * Advisories that affect the baseline and that an `audit.toml` ignores: shown with the file that
   * ignores them, never counted. Absent when there are none.
   */
  readonly ignoredVulnerabilities?: readonly (PackageVulnerability & {
    readonly ignoredBy: string;
  })[];
  /**
   * Why this install could not be fully checked for vulnerabilities, so none is reported and none is
   * ruled out: never read as "safe".
   */
  readonly vulnerabilityGap?: string;
}

export interface InstalledPackage {
  readonly consolidation?: Consolidation;
  readonly description?: string;
  /** The crate name, which is what rows are grouped by: two keys that rename one crate are one row. */
  /** The most severe vulnerability of any install, or none when no install has one. */
  readonly highestSeverity?: VulnerabilitySeverity;
  readonly id: string;
  /** The phrased informational advisories, when any install's baseline has one. */
  readonly informational?: string;
  /** The phrased advisories an `audit.toml` ignores, when any install's baseline has one. */
  readonly ignoredNotice?: string;
  readonly installs: readonly PackageInstall[];
  readonly lookup: LookupStatus;
  readonly lookupMessage?: string;
  /** The highest update any install can move to. */
  readonly updateVersion?: string;
  /** The phrased yanked notice, when a baseline in any project is yanked. */
  readonly yanked?: string;
}

export interface PackageManagerState {
  /** Why no change can be made at all, other than an untrusted workspace: no Cargo, or too old a one. */
  readonly changesBlockedReason?: string;
  /** A change is running, phrased as the title of the progress shown for it. */
  readonly operation?: string;
  readonly includePrerelease: boolean;
  /** Crates are still being asked about, so a crate without an update may not be done yet. */
  readonly lookupInProgress: boolean;
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  readonly sources: readonly RegistrySource[];
  readonly status: 'error' | 'loading' | 'ready';
  readonly trusted: boolean;
  readonly warnings: readonly string[];
}

export interface SearchResultItem {
  readonly description?: string;
  readonly downloads?: number;
  readonly id: string;
  readonly installedProjects: readonly string[];
  readonly installedVersions: readonly string[];
  /** The newest version crates.io names for the crate. */
  readonly latest?: string;
}

export interface PackageVersionSummary {
  readonly prerelease: boolean;
  readonly version: string;
  readonly yanked: boolean;
}

export interface CrateDependency {
  readonly kind: DependencyKind;
  readonly name: string;
  readonly optional: boolean;
  readonly requirement: string;
  readonly target?: string;
}

export interface PackageVersionDetails {
  readonly dependencies: readonly CrateDependency[];
  /** Feature names, read-only: a feature is not a package. */
  readonly features: readonly string[];
  readonly license?: string;
  readonly rustVersion?: string;
  readonly version: string;
  readonly yanked: boolean;
}

export interface PackageDetails {
  readonly description?: string;
  /** Only `http:` and `https:` addresses reach the webview; it draws only those as links. */
  readonly documentation?: string;
  readonly homepage?: string;
  readonly id: string;
  readonly repository?: string;
  readonly selected?: PackageVersionDetails;
  /** The index's versions, newest first, yanked ones included and marked. */
  readonly versions: readonly PackageVersionSummary[];
}
