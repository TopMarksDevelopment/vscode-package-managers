/**
 * Serializable view data computed by the extension host. The webview renders these values as-is
 * rather than re-deriving package rules, so every decision has a single owner. Nothing here is an
 * address or a path outside the workspace: an index's address, a direct reference, a folder a
 * dependency names and everything in the user's own configuration stay in the host, because any of
 * them can hold a user name and password.
 */

/** What a dependency is needed for: always, with an extra, or in a dependency group. */
export interface DependencySection {
  readonly kind: 'group' | 'optional' | 'runtime';
  /** The extra or the group; absent for a runtime dependency. */
  readonly name?: string;
}

/**
 * Which table declares a dependency. The standard tables can be changed through uv or Poetry,
 * Poetry's own through Poetry, and an older `dev-dependencies` table or a requirements file through
 * nothing.
 */
export type DeclarationTable =
  'dependency-groups' | 'legacy' | 'poetry' | 'project' | 'requirements';

/** Only `index` can be looked up or updated; `local` is a folder, a repository or an address. */
export type DependencySource = 'index' | 'local';

/** The tool a project's changes are made with, when the project shows which one it uses. */
export type Tool = 'poetry' | 'uv';

/** CVSS's names, with `medium` shown as `moderate`, and a missing or unreadable one as `unknown`. */
export type VulnerabilitySeverity = 'critical' | 'high' | 'low' | 'moderate' | 'unknown';

/** One advisory that affects a baseline version: the records of a vulnerability joined into one. */
export interface PackageVulnerability {
  readonly advisoryUrl?: string;
  /** The ids the same vulnerability is also known by (`PYSEC-…` for a `GHSA-…`). */
  readonly aliases: readonly string[];
  readonly cve?: string;
  readonly id: string;
  readonly severity: VulnerabilitySeverity;
  readonly title?: string;
}

/**
 * How an update is made: `lock` moves the locked version within the declared requirement; `pin`
 * replaces an exact pin with another; `outside` is a version the requirement does not allow and that
 * is not a pin, which is named and left to the user, because rewriting a range means choosing its
 * other end. `unknown` is a requirement that cannot be compared.
 */
export type UpdateRoute = 'lock' | 'outside' | 'pin' | 'unknown';

/**
 * What the lookup of a package found. `notAsked` is one that was not asked about yet and says
 * nothing about it; `skipped` is a package this view does not ask about (another index, a project
 * whose indexes are not read, more packages than it looks up), which is never the same as missing.
 */
export type LookupStatus = 'failed' | 'found' | 'notAsked' | 'notFound' | 'pending' | 'skipped';

/**
 * What bringing one package to one version across the projects that declare it comes to: `needed`
 * has the version they would all move to; `unavailable` is a package left out, with the reason.
 */
export type Consolidation =
  | { readonly kind: 'needed'; readonly version: string }
  | { readonly kind: 'unavailable'; readonly reason: string };

/** What consolidating does to one install: moves it to a version, or holds it, with the reason. */
export type InstallConsolidation =
  | { readonly kind: 'hold'; readonly reason: string }
  | { readonly kind: 'move'; readonly version: string };

export interface DependencyReference {
  /**
   * The version the lock records for this declaration, or the version an exact pin in a requirements
   * file names. Never what an environment holds: the view does not look in one.
   */
  readonly baseline?: string;
  /** The index a dependency is pinned to, by the name the project gives it: never an address. */
  readonly index?: string;
  /** Where in a requirements file the line is, which the file is opened at. */
  readonly line?: number;
  /** The name as the first project spells it; rows are grouped by its normalised form. */
  readonly name: string;
  /** Why the row has no baseline, or what else is true of it, phrased. */
  readonly note?: string;
  /** The requirement is an exact pin (`==1.2.3`), which is the one form an update may replace. */
  readonly pinned: boolean;
  /** Why this declaration cannot be removed through the project's tool, when it cannot. */
  readonly removeBlockedReason?: string;
  /** The requirement as written; absent when there is none. */
  readonly requirement?: string;
  /** Why the tool would not write a new requirement over this one cleanly, when it would not. */
  readonly requirementBlockedReason?: string;
  /**
   * The indexes it is asked of when they are not simply PyPI, as keys the host gave them (`i1>pypi`):
   * never a name or an address. A package with one is not sent to the advisory database.
   */
  readonly route?: string;
  readonly section: DependencySection;
  /** Why this package is not asked about, when it is not. */
  readonly skippedReason?: string;
  readonly source: DependencySource;
  /** Whether the requirement is PEP 440's syntax or Poetry's own. */
  readonly syntax: 'pep440' | 'poetry';
  readonly table: DeclarationTable;
}

export type LockStatus =
  | { readonly kind: 'none' }
  | { readonly kind: 'read'; readonly relativePath: string }
  | { readonly kind: 'unread'; readonly reason: string; readonly relativePath: string };

export interface ProjectSummary {
  /**
   * The project's tool keeps a lock and there is none, so creating one would not replace one. Never
   * set for a lock that exists or could not be read.
   */
  readonly canCreateLock?: true;
  /**
   * Why nothing in this project can be changed (a requirements file, no tool, no lock, dependencies
   * only a build backend knows), when that is so. Said where a change is offered.
   */
  readonly changeBlockedReason?: string;
  /** A `pyproject.toml`, or one requirements file. */
  readonly kind: 'pyproject' | 'requirements';
  /** Which lock the project's versions come from, or that there is none. */
  readonly lock: LockStatus;
  readonly name: string;
  /** What bears on reading the project, phrased. */
  readonly notes: readonly string[];
  readonly packages: readonly DependencyReference[];
  readonly relativePath: string;
  /**
   * The `requires-python` the project declares, as a specifier set, which decides which versions of
   * a package it can take. Absent when it declares none, which is not "any".
   */
  readonly requiresPython?: string;
  /** Set when `requiresPython` is in Poetry's own syntax (`^3.9`), not a PEP 440 specifier set. */
  readonly requiresPythonSyntax?: 'poetry';
  /** The groups and extras the project defines, which Install can add to. */
  readonly sections: readonly DependencySection[];
  /**
   * The sources or named indexes a Poetry or uv project's own files name whose host the user's
   * `trustedIndexHosts` does not list, by name. Poetry looks a password up by a source's name, and
   * uv reads `UV_INDEX_<NAME>_USERNAME` and `_PASSWORD`, and each sends it to the address the file
   * gives that name, so the tool is run without them, and Poetry's keyring stays off.
   */
  readonly sourcesOutsideTrustedHosts?: readonly string[];
  /**
   * Poetry would fetch a git repository over http or https for the project, from its
   * `pyproject.toml` or `poetry.lock`. Poetry sends a password for such an address by matching its
   * path alone to a repository it knows, so its keyring stays off, and `withheld` names each
   * repository whose address has the same path on another host: Poetry is run with that name's
   * password variable empty, which also keeps a password in `auth.toml` from being sent. Names
   * only.
   */
  readonly gitOverHttp?: { readonly withheld: readonly string[] };
  /** The tool the project uses, when it shows one and only one. */
  readonly tool?: Tool;
  readonly uri: string;
  /** The uv workspace the project is a member of, when it is one. */
  readonly workspace?: { readonly name: string; readonly uri: string };
}

/**
 * A place packages come from, as the Sources tab shows it. Only a name, a host and where it is
 * declared are kept: never the address, a user name, a password or a path outside the workspace.
 */
export interface IndexSource {
  /** A credential is sent to it; never which user or what value. */
  readonly credentialSet: boolean;
  /** A workspace file that declares it, which Open shows. */
  readonly file?: { readonly uri: string };
  readonly key: string;
  /** What it is, in words: "Default index", "Extra index", "Explicit index". */
  readonly kind: string;
  readonly name: string;
  /** Where it is declared: a workspace path, "your own pip configuration", "the environment". */
  readonly origin: string;
  /** The host of its address. */
  readonly place?: string;
  /** Whether lookups ask it; when not, `reason` says why. */
  readonly queried: boolean;
  readonly reason?: string;
  /** Which tool reads it: `pip`, `uv` or `Poetry`; absent for PyPI, which all do. */
  readonly tool?: string;
  /** The projects whose dependencies are asked of it. */
  readonly usedBy: readonly string[];
  /** One of the user's own configuration files holds it, so Open shows that file. */
  readonly userFile?: 'pip' | 'uv';
}

export interface PackageInstall {
  /** Held by the user, here or through a project sharing its lock (see `holds.ts`); bulk changes skip it. */
  readonly held?: 'here' | 'shared';
  readonly baseline?: string;
  readonly consolidation?: InstallConsolidation;
  readonly index?: string;
  readonly line?: number;
  readonly note?: string;
  readonly pinned: boolean;
  readonly projectName: string;
  readonly projectUri: string;
  /** Why removing this declaration is refused, when it is. */
  readonly removeBlockedReason?: string;
  readonly requirement?: string;
  /** Why a change that writes this declaration's requirement is refused, when it is. */
  readonly requirementBlockedReason?: string;
  readonly section: DependencySection;
  readonly source: DependencySource;
  /** Whether the requirement is PEP 440's syntax or Poetry's own. */
  readonly syntax: 'pep440' | 'poetry';
  readonly table: DeclarationTable;
  /**
   * Why no update could be looked for, so none is offered and none is ruled out: no baseline, a
   * package that was not asked about, or an answer that failed. Never read as "up to date".
   */
  readonly updateGap?: string;
  /** A newer version left out because it needs a newer Python than the project declares. */
  readonly heldBack?: string;
  /** Where the lock alone can move, when the newest version needs a new requirement. */
  readonly lockUpdateVersion?: string;
  /** What to know before the update is made, or why it is only named. */
  readonly updateNote?: string;
  readonly updateRoute?: UpdateRoute;
  /**
   * The newest version that is newer than the baseline and may be offered (not yanked, a
   * pre-release only when asked for, within the project's `requires-python`), whether or not the
   * requirement allows it.
   */
  readonly updateVersion?: string;
  /** The advisories that affect the baseline, and only that. */
  readonly vulnerabilities: readonly PackageVulnerability[];
  /**
   * Why this install could not be checked for vulnerabilities, so none is reported and none is ruled
   * out: never read as "safe".
   */
  readonly vulnerabilityGap?: string;
  /** The baseline is a version the index marks yanked. */
  readonly yanked: boolean;
}

export interface InstalledPackage {
  readonly consolidation?: Consolidation;
  readonly description?: string;
  /** The most severe vulnerability of any install, or none when no install has one. */
  readonly highestSeverity?: VulnerabilitySeverity;
  /** The normalised name, which is what rows are grouped by. */
  readonly id: string;
  readonly installs: readonly PackageInstall[];
  readonly lookup: LookupStatus;
  readonly lookupMessage?: string;
  /** The name as the first project that declares it spells it. */
  readonly name: string;
  /** The highest update any install can move to. */
  readonly updateVersion?: string;
  /** The phrased yanked notice, when a baseline in any project is yanked. */
  readonly yanked?: string;
}

export interface PackageManagerState {
  /** Why no change can be made at all, other than an untrusted workspace. */
  readonly changesBlockedReason?: string;
  readonly includePrerelease: boolean;
  /** Packages are still being asked about, so one without an update may not be done yet. */
  readonly lookupInProgress: boolean;
  /** A change is running, phrased as the title of the progress shown for it. */
  readonly operation?: string;
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  readonly sources: readonly IndexSource[];
  readonly status: 'error' | 'loading' | 'ready';
  readonly trusted: boolean;
  readonly warnings: readonly string[];
}

export interface SearchResultItem {
  readonly description?: string;
  readonly id: string;
  readonly installedProjects: readonly string[];
  readonly installedVersions: readonly string[];
  /** The newest version the index names that is not a pre-release, else the newest. */
  readonly latest?: string;
}

export interface PackageVersionSummary {
  readonly prerelease: boolean;
  readonly version: string;
  readonly yanked: boolean;
}

export interface PackageVersionDetails {
  /** When the version's first file was uploaded, as an ISO date. */
  readonly published?: string;
  /** The `requires-python` of the version's files. */
  readonly requiresPython?: string;
  readonly version: string;
  /** Whether the index offers a wheel of it; without one, uv would have to build it. */
  readonly wheel: boolean;
  readonly yanked: boolean;
  /** The index's reason for yanking it, as text. */
  readonly yankedReason?: string;
}

export interface PackageLink {
  readonly label: string;
  /** Only `http:` and `https:` addresses reach the webview; it draws only those as links. */
  readonly url: string;
}

export interface PackageDetails {
  readonly description?: string;
  readonly id: string;
  readonly license?: string;
  readonly links: readonly PackageLink[];
  readonly name: string;
  readonly selected?: PackageVersionDetails;
  /** The index's versions, newest first, yanked ones included and marked. */
  readonly versions: readonly PackageVersionSummary[];
}
