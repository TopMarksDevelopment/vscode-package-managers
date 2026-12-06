/**
 * Serializable view data computed by the extension host. The webview renders these values as-is
 * rather than re-deriving package rules, so every decision has a single owner. Nothing here is an
 * address or a path: a repository is only its host, and a git URL, a path dependency's folder and
 * `PUB_HOSTED_URL`'s value stay in the host, because any of them can hold a user name and password.
 */

/** The two sections a row comes from. `dependency_overrides` is a note on a row, never a row. */
export type DependencySection = 'dependencies' | 'dev_dependencies';

/** Where a declaration says the package comes from; `invalid` is one pub would refuse. */
export type DependencySource = 'git' | 'hosted' | 'invalid' | 'path' | 'sdk';

/**
 * What the lookup of a package found. `notAsked` says nothing about it; `skipped` is a package this
 * view does not ask about (git, path, SDK, a repository not asked while the workspace is untrusted),
 * which is never the same as missing.
 */
export type LookupStatus = 'failed' | 'found' | 'notAsked' | 'notFound' | 'pending' | 'skipped';

/** CVSS's names, with `medium` shown as `moderate`, and a missing or unreadable one as `unknown`. */
export type VulnerabilitySeverity = 'critical' | 'high' | 'low' | 'moderate' | 'unknown';

/** One advisory that affects a locked version: the records of a vulnerability joined into one. */
export interface PackageVulnerability {
  readonly advisoryUrl?: string;
  /** The ids the same vulnerability is also known by (`CVE-…` for a `GHSA-…`). */
  readonly aliases: readonly string[];
  readonly cve?: string;
  readonly id: string;
  readonly severity: VulnerabilitySeverity;
  readonly title?: string;
}

/**
 * How an update is made: `within` moves the lock inside the declared constraint; `past` is a
 * version the constraint does not allow, offered as a new `^` constraint; `unknown` is a constraint
 * that could not be compared.
 */
export type UpdateRoute = 'past' | 'unknown' | 'within';

/**
 * What bringing one package to one version across the projects that declare it comes to: `needed`
 * has the version they would all move to; `unavailable` is a package left out, with the reason.
 */
export type Consolidation =
  | { readonly kind: 'needed'; readonly version: string }
  | { readonly kind: 'unavailable'; readonly reason: string };

/**
 * What consolidating does to one install: moves it to a version, through the lock alone
 * (`upgrade`, when its constraint allows the version) or a raised constraint (`add`), or holds it,
 * with the reason.
 */
export type InstallConsolidation =
  | { readonly kind: 'hold'; readonly reason: string }
  | { readonly kind: 'move'; readonly version: string; readonly via: 'add' | 'upgrade' };

export interface DependencyReference {
  /** The constraint as written; absent for a git, path or SDK dependency that gives none. */
  readonly constraint?: string;
  /** The version `pubspec.lock` records, when the lock has the package. */
  readonly locked?: string;
  /**
   * The lock does not agree with this declaration: it lacks it, resolved it from another source,
   * or records a version the constraint does not allow. pub has not resolved the pubspec as it is.
   */
  readonly lockMismatch?: true;
  readonly name: string;
  /** What else is true of it, phrased: an override, a lock that disagrees, a refusal. */
  readonly notes: readonly string[];
  /** `dependency_overrides` names it, so the override, not the constraint, decides. */
  readonly overridden: boolean;
  /** The host of the repository it is looked up in; absent when it is not looked up. */
  readonly repository?: string;
  /** The SDK an `sdk:` dependency names, as written. */
  readonly sdk?: string;
  readonly section: DependencySection;
  /** Why it is not looked up, when it is not. */
  readonly skippedReason?: string;
  readonly source: DependencySource;
}

export type LockStatus =
  | { readonly kind: 'none' }
  | { readonly kind: 'read'; readonly relativePath: string }
  | { readonly kind: 'unread'; readonly reason: string; readonly relativePath: string };

export interface ProjectSummary {
  /** Why nothing in it can be changed now, phrased; absent when a change can be tried. */
  readonly changeBlockedReason?: string;
  /** `environment`'s constraints, as written, which decide which versions it can take. */
  readonly environment: { readonly flutter?: string; readonly sdk?: string };
  /** It, or a member of its workspace, depends on the Flutter SDK. */
  readonly flutter: boolean;
  /** The advisories its `ignored_advisories` names; shown, never written. */
  readonly ignoredAdvisories: readonly string[];
  /** Which lock its versions come from: its own, its workspace root's, or none. */
  readonly lock: LockStatus;
  /**
   * Why its lock does not match the pubspecs it is the lock of, phrased: a declaration the lock
   * lacks or resolved elsewhere, or one the lock records as direct that no pubspec declares now.
   */
  readonly lockStale?: string;
  readonly name: string;
  /** What bears on reading the project, phrased. */
  readonly notes: readonly string[];
  readonly packages: readonly DependencyReference[];
  readonly relativePath: string;
  /** The pubspec could not be read, so it has no rows; the reason is in `notes`. */
  readonly unread?: true;
  readonly uri: string;
  /** The pub workspace it is a member of, when it is one. */
  readonly workspace?: { readonly name: string; readonly uri: string };
}

/** Where packages that name no repository of their own are looked up. */
export interface DefaultRepository {
  /** Its host, when the address is one pub accepts. */
  readonly host?: string;
  /** `PUB_HOSTED_URL` from the environment the extension runs in, or pub.dev when it is unset. */
  readonly origin: 'environment' | 'pub.dev';
  /** Why `PUB_HOSTED_URL` is not used, phrased without its value. */
  readonly problem?: string;
}

/**
 * One row of the Sources tab: the default repository, each hosted address the projects name, and
 * the user's token file. Nothing here is an address, a path, a token or a variable's value: a
 * repository is its host, and a token is said to be set, or to come from a variable by its name.
 */
export interface DartSource {
  /** A digest of the address, never the address. */
  readonly key: string;
  readonly kind: 'default' | 'hosted' | 'tokens';
  /** The host, the file's name, or "Address not shown". */
  readonly name: string;
  /** Where it is set, in words: "built in", "PUB_HOSTED_URL in your environment". */
  readonly origin: string;
  /** Whether lookups ask it; when not, `reason` says why. */
  readonly queried: boolean;
  readonly reason?: string;
  /** Whether a token goes to it and from where, or why not, phrased; never the token. */
  readonly token?: string;
  /** The projects whose dependencies name it or are looked up in it. */
  readonly usedBy: readonly string[];
}

export interface PackageInstall {
  /** Held by the user, here or through a project sharing its lock (see `holds.ts`); bulk changes skip it. */
  readonly held?: 'here' | 'shared';
  /** Why this declaration cannot be changed from here, phrased; the project's reason comes first. */
  readonly changeBlockedReason?: string;
  readonly consolidation?: InstallConsolidation;
  readonly constraint?: string;
  /** Why a newer version was not chosen: it needs a newer Dart or Flutter than the project declares. */
  readonly heldBack?: string;
  /** For an update `past` the constraint: the newest version the constraint still allows. */
  readonly lockUpdateVersion?: string;
  readonly locked?: string;
  readonly notes: readonly string[];
  readonly overridden: boolean;
  readonly projectName: string;
  readonly projectUri: string;
  readonly repository?: string;
  /** The locked version is one the repository has retracted. */
  readonly retracted: boolean;
  readonly sdk?: string;
  readonly section: DependencySection;
  readonly skippedReason?: string;
  readonly source: DependencySource;
  /**
   * Why nothing newer could be looked for: no lock, a repository not asked, a package not found.
   * Never to be read as "up to date".
   */
  readonly updateGap?: string;
  /** What to tell the user about the update before anything runs. */
  readonly updateNote?: string;
  readonly updateRoute?: UpdateRoute;
  /** The newest version that is newer than the locked one and may be offered. */
  readonly updateVersion?: string;
  /** The advisories that affect the locked version, and only that. */
  readonly vulnerabilities: readonly PackageVulnerability[];
  /**
   * Why this install could not be checked for vulnerabilities, so none is reported and none is ruled
   * out: never read as "safe".
   */
  readonly vulnerabilityGap?: string;
}

export interface InstalledPackage {
  readonly consolidation?: Consolidation;
  readonly description?: string;
  /** The repository marks the package discontinued; `replacedBy` is its suggestion, if any. */
  readonly discontinued?: { readonly replacedBy?: string };
  /** The most severe vulnerability of any install, or none when no install has one. */
  readonly highestSeverity?: VulnerabilitySeverity;
  /** The package name, which is what rows are grouped by: pub's names are compared as written. */
  readonly id: string;
  readonly installs: readonly PackageInstall[];
  readonly lookup: LookupStatus;
  readonly lookupMessage?: string;
  readonly name: string;
  /** The phrased retracted notice, when a locked version in any project is retracted. */
  readonly retracted?: string;
  /** The newest update any install has, for the tab's count and the row's target. */
  readonly updateVersion?: string;
}

export interface PackageManagerState {
  /** Why no change can be made at all, other than an untrusted workspace. */
  readonly changesBlockedReason?: string;
  readonly defaultRepository: DefaultRepository;
  readonly includePrerelease: boolean;
  /** Packages are still being asked about. */
  readonly lookupInProgress: boolean;
  /** The change under way, phrased; no other is started until it finishes. */
  readonly operation?: string;
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  /** The Sources tab: the default repository, each hosted address, then the token file. */
  readonly sources: readonly DartSource[];
  readonly status: 'error' | 'loading' | 'ready';
  readonly trusted: boolean;
  readonly warnings: readonly string[];
}

export interface SearchResultItem {
  readonly description?: string;
  readonly id: string;
  readonly installedProjects: readonly string[];
  readonly installedVersions: readonly string[];
  /** The repository's `latest`, when the name was looked up. */
  readonly latest?: string;
}

export interface PackageVersionSummary {
  readonly prerelease: boolean;
  readonly retracted: boolean;
  readonly version: string;
}

export interface PackageVersionDetails {
  /** The Flutter its pubspec's `environment.flutter` asks for, as written. */
  readonly flutter?: string;
  /** When it was published, as an ISO date. */
  readonly published?: string;
  readonly retracted: boolean;
  /** The Dart its pubspec's `environment.sdk` asks for, as written. */
  readonly sdk?: string;
  readonly version: string;
}

/** pub.dev's own numbers for a package; nothing like it comes from another repository. */
export interface PackageScore {
  readonly downloads30Days?: number;
  readonly grantedPoints?: number;
  readonly likes?: number;
  readonly maxPoints?: number;
  /** The publisher's tags and pub.dev's, such as `sdk:flutter` or `publisher:dart.dev`. */
  readonly tags: readonly string[];
}

export interface PackageLink {
  readonly label: string;
  /** Only `http:` and `https:` addresses reach the webview; it draws only those as links. */
  readonly url: string;
}

export interface PackageDetails {
  readonly description?: string;
  readonly discontinued?: { readonly replacedBy?: string };
  readonly id: string;
  readonly links: readonly PackageLink[];
  readonly name: string;
  /** What else the panel should say about where it was asked, phrased. */
  readonly notes: readonly string[];
  /** The host of the repository that answered. */
  readonly repository: string;
  readonly score?: PackageScore;
  readonly selected?: PackageVersionDetails;
  /** The repository's versions, newest first, retracted ones included and marked. */
  readonly versions: readonly PackageVersionSummary[];
}
