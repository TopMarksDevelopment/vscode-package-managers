/**
 * Serializable view data computed by the extension host. The webview renders these values as-is
 * rather than re-deriving package rules, so every decision has a single owner. Nothing here is an
 * address or a folder's path: a proxy's address, a `replace` target and a `use` folder stay in the
 * host, because any of them can be the repository's text or hold a user name and password.
 */

/** How a `replace` directive redirects a module: to a folder on disk, or to another module. */
export type Replacement = 'folder' | 'module';

/**
 * What `go.sum` says of a requirement: `recorded` when it holds the hash of the version's source,
 * `missing` when there is a `go.sum` that does not, and `unknown` when there is none to ask.
 */
export type Checksum = 'missing' | 'recorded' | 'unknown';

/**
 * What the lookup of a module found. A module is asked about in the proxy only when it is opened
 * or searched for in this version; `skipped` is a module that is not asked about (private, or no
 * proxy that can be asked), which is never the same as missing.
 */
export type LookupStatus = 'failed' | 'found' | 'notAsked' | 'notFound' | 'pending' | 'skipped';

/** CVSS's names, with `medium` shown as `moderate`, and a missing or unreadable one as `unknown`. */
export type VulnerabilitySeverity = 'critical' | 'high' | 'low' | 'moderate' | 'unknown';

/** One advisory that affects a recorded version: the records of a vulnerability joined into one. */
export interface PackageVulnerability {
  readonly advisoryUrl?: string;
  /** The ids the same vulnerability is also known by (`GO-…` for a `GHSA-…`). */
  readonly aliases: readonly string[];
  readonly cve?: string;
  readonly id: string;
  readonly severity: VulnerabilitySeverity;
  readonly title?: string;
}

export interface DependencyReference {
  /** The version `go.mod` records: exact, not a range. */
  readonly baseline: string;
  readonly checksum: Checksum;
  /** Versions of this module that this project's `exclude` directives forbid. */
  readonly excluded?: readonly string[];
  /** The line of the `require`, which the file is opened at. */
  readonly line: number;
  /** What bears on this requirement, phrased. */
  readonly note?: string;
  /** The module path, which is also its id. */
  readonly path: string;
  /** The version is a pseudo-version: a commit, not a release. */
  readonly pseudo: boolean;
  readonly replaced?: Replacement;
}

export type LockStatus =
  | { readonly kind: 'none' }
  | { readonly kind: 'read'; readonly relativePath: string }
  | { readonly kind: 'unread'; readonly reason: string; readonly relativePath: string };

export interface ProjectSummary {
  /**
   * Whether Create go.sum is offered here: there are requirements, no `go.sum` (nor, in a workspace,
   * a `go.work.sum`) and no vendor folder. The host decides; the view only draws the button.
   */
  readonly canCreateLock: boolean;
  /**
   * Why nothing can be added or raised here, when that is so (no hashes to check against, a vendor
   * folder, a `go.sum` that cannot be read): the reason to show, never a command.
   */
  readonly changeBlockedReason?: string;
  /** The `go` line of `go.mod`, as written. */
  readonly goVersion?: string;
  /** How many `// indirect` requirements the file holds, which are not listed. */
  readonly indirectCount: number;
  /** Which `go.sum` (or the workspace's `go.work.sum`) the project's hashes come from, if any. */
  readonly lock: LockStatus;
  /** The module path. */
  readonly name: string;
  /** What bears on reading the project, phrased. */
  readonly notes: readonly string[];
  readonly packages: readonly DependencyReference[];
  readonly relativePath: string;
  readonly uri: string;
  /** A `vendor/modules.txt` is present, so Go builds from the folder. */
  readonly vendored: boolean;
  /** The `go.work` the project is a member of, when it is. */
  readonly workspace?: { readonly name: string; readonly uri: string };
}

/**
 * What Consolidate would do to a module: bring every project that requires it lower than the highest
 * recorded version up to that version, or nothing, with the reason the module is left out.
 */
export type Consolidation =
  | { readonly kind: 'needed'; readonly version: string }
  | { readonly kind: 'unavailable'; readonly reason: string };

export interface PackageInstall {
  /** Held by the user, here or through a project sharing its lock (see `holds.ts`); bulk changes skip it. */
  readonly held?: 'here' | 'shared';
  readonly baseline: string;
  /**
   * Why Install and Update cannot change this requirement, when they cannot: its project's reason,
   * or that a `replace` makes the change mean nothing. Absent means they can.
   */
  readonly changeBlockedReason?: string;
  readonly checksum: Checksum;
  /**
   * Set when Consolidate acts on this requirement: it moves to the version the module's row names, or
   * is held back for the reason given.
   */
  readonly consolidation?:
    | { readonly kind: 'hold'; readonly reason: string }
    | { readonly kind: 'move'; readonly version: string };
  /** Versions this project's `exclude` forbids. */
  readonly excluded?: readonly string[];
  readonly line: number;
  readonly note?: string;
  readonly projectName: string;
  readonly projectUri: string;
  readonly pseudo: boolean;
  readonly replaced?: Replacement;
  /** Why Uninstall cannot remove this requirement, when it cannot. */
  readonly removeBlockedReason?: string;
  /** The baseline is a version its module's author has retracted. */
  readonly retracted: boolean;
  /**
   * Why no update could be looked for, so none is offered and none is ruled out: a module the proxy
   * was not asked about, a pseudo-version, or an answer that failed. Never read as "up to date".
   */
  readonly updateGap?: string;
  /**
   * Why the update cannot be taken here although one exists: the version needs a newer Go than the
   * one found, and every command runs with `GOTOOLCHAIN=local`, so Go would refuse it.
   */
  readonly updateBlockedReason?: string;
  /** What to know before the update is made, for example that it raises the project's `go` line. */
  readonly updateNote?: string;
  /** The highest version newer than the baseline that may be offered. */
  readonly updateVersion?: string;
  /** The advisories that affect the recorded version. */
  readonly vulnerabilities: readonly PackageVulnerability[];
  /**
   * Why this install could not be checked for vulnerabilities, so none is reported and none is ruled
   * out: never read as "safe".
   */
  readonly vulnerabilityGap?: string;
}

export interface InstalledPackage {
  /** What Consolidate would do to the module, when projects require it at different versions. */
  readonly consolidation?: Consolidation;
  /** The most severe vulnerability of any install, or none when no install has one. */
  readonly highestSeverity?: VulnerabilitySeverity;
  /** The module path, which is what rows are grouped by. */
  readonly id: string;
  readonly installs: readonly PackageInstall[];
  readonly lookup: LookupStatus;
  readonly lookupMessage?: string;
  /** The module's deprecation message, when the proxy's latest `go.mod` carries one. */
  readonly deprecated?: string;
  /** The phrased notice, when a baseline in any project is a retracted version. */
  readonly retracted?: string;
  /** The highest update any install can move to. */
  readonly updateVersion?: string;
}

/** One row of the Sources tab. Nothing here is an address, a user name, a password or a path. */
export interface GoSource {
  /** How many modules of the workspace a pattern covers, and their paths. */
  readonly coverCount?: number;
  readonly covers?: readonly string[];
  /** A credential is sent to this proxy, and from which place: never which user or what value. */
  readonly credentialFrom?: '.netrc' | 'GOPROXY';
  readonly key: string;
  readonly kind: 'credentials' | 'direct' | 'noproxy' | 'nosumdb' | 'off' | 'private' | 'proxy';
  /** A host, the word `direct` or `off`, or a pattern. */
  readonly name: string;
  /** Where the setting comes from, in words: "the environment", "your own Go configuration". */
  readonly origin: string;
  /** Whether lookups ask it; when not, `reason` says why. */
  readonly queried: boolean;
  readonly reason?: string;
  /** The user's own `go env` file holds this setting, so Open shows it. */
  readonly userFile?: true;
}

export interface PackageManagerState {
  /** Why no change can be made at all (no Go, or one too old); absent when changes are possible. */
  readonly changesBlockedReason?: string;
  readonly includePrerelease: boolean;
  /** Modules are still being asked about, so a module without an update may not be done yet. */
  readonly lookupInProgress: boolean;
  /** What is being changed now, for example `Updating github.com/a/b`; absent when nothing is. */
  readonly operation?: string;
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  /** The Sources tab: the proxy chain, then the patterns, then where credentials come from. */
  readonly sources: readonly GoSource[];
  readonly status: 'error' | 'loading' | 'ready';
  readonly trusted: boolean;
  readonly warnings: readonly string[];
}

export interface SearchResultItem {
  readonly description?: string;
  readonly id: string;
  readonly installedProjects: readonly string[];
  readonly installedVersions: readonly string[];
  /** The newest release the proxy names for the module. */
  readonly latest?: string;
}

export interface PackageVersionSummary {
  readonly prerelease: boolean;
  readonly pseudo: boolean;
  readonly retracted: boolean;
  readonly version: string;
}

export interface PackageVersionDetails {
  /** The `go` line of this version's `go.mod`. */
  readonly goVersion?: string;
  /** When the proxy says the version was made, as an ISO date. */
  readonly published?: string;
  readonly retracted: boolean;
  readonly version: string;
}

export interface PackageDetails {
  readonly deprecated?: string;
  readonly id: string;
  readonly selected?: PackageVersionDetails;
  /** The proxy's versions, newest first, retracted ones included and marked. */
  readonly versions: readonly PackageVersionSummary[];
}
