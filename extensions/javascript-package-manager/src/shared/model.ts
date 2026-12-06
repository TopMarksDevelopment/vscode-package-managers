/**
 * Serializable view data computed by the extension host. The webview renders these values as-is
 * rather than re-deriving package rules, so every decision has a single owner.
 */

export type PackageManagerName = 'bun' | 'npm' | 'pnpm' | 'yarn';

/** Where the project's package manager came from, so an assumption is never presented as a fact. */
export type ManagerSource = 'default' | 'lockfile' | 'packageManager';

export type DependencyKind = 'development' | 'optional' | 'peer' | 'runtime';

export type VulnerabilitySeverity = 'critical' | 'high' | 'low' | 'moderate' | 'unknown';

export interface DependencyReference {
  readonly kind: DependencyKind;
  readonly name: string;
  /** The declared specifier exactly as written, for example `^4.17.0` or `workspace:*`. */
  readonly range: string;
  /** The version that is installed, and where that was read: a lockfile, or the installed copy. */
  readonly resolved?: string;
  readonly resolvedFrom?: 'installed' | 'lockfile';
}

export interface ProjectSummary {
  readonly manager: PackageManagerName;
  readonly managerSource: ManagerSource;
  readonly name: string;
  readonly packages: readonly DependencyReference[];
  readonly relativePath: string;
  /**
   * The folder of the nearest lockfile above the project, which workspace members share: an install
   * in one member can move what the lock resolves for another. Absent when there is none.
   */
  readonly lockDirectory?: string;
  readonly uri: string;
  /** `engines.vscode` as the manifest writes it, when it has one; it caps `@types/vscode`. */
  readonly vscodeEngine?: string;
  /** Why this project's dependencies cannot be changed from here, when they cannot. */
  readonly writeBlockedReason?: string;
}

export interface PackageVulnerability {
  readonly advisoryUrl?: string;
  readonly severity: VulnerabilitySeverity;
  readonly title?: string;
}

export interface PackageInstall {
  /** Held by the user, here or through a project sharing its lock (see `holds.ts`); bulk changes skip it. */
  readonly held?: 'here' | 'shared';
  /** The version compared against registry data: the one installed, else the range's lowest version. */
  readonly baseline?: string;
  /** `range` only when the range names one version outright; no other range gives a baseline. */
  readonly baselineSource?: 'installed' | 'lockfile' | 'range';
  /** Why Consolidate leaves this install where it is, when the target is not allowed here. */
  readonly consolidateBlockedReason?: string;
  /**
   * What Consolidate lines projects up by: the baseline, else the lowest version the range permits.
   * It says what is declared, not what is installed, so nothing is checked against it.
   */
  readonly declaredVersion?: string;
  readonly kind: DependencyKind;
  readonly projectName: string;
  readonly projectUri: string;
  readonly range: string;
  readonly removeBlockedReason?: string;
  readonly updateBlockedReason?: string;
  /**
   * Why a newer version is not offered: it needs a later VS Code than the project's
   * `engines.vscode` allows. Said whether or not an older update is offered in its place.
   */
  readonly updateCapNote?: string;
  /** A newer version that this dependency can be updated to. */
  readonly updateVersion?: string;
  readonly vulnerabilities: readonly PackageVulnerability[];
}

export type LookupStatus = 'failed' | 'found' | 'notFound' | 'pending' | 'skipped';

export interface InstalledPackage {
  readonly consolidationNeeded: boolean;
  /** The highest declared version among the installs, the default target for consolidation. */
  readonly consolidationVersion?: string;
  readonly deprecated?: string;
  readonly description?: string;
  readonly highestSeverity?: VulnerabilitySeverity;
  readonly id: string;
  readonly installs: readonly PackageInstall[];
  readonly latestVersion?: string;
  readonly lookup: LookupStatus;
  readonly lookupMessage?: string;
  /** Distinct declared ranges, in version order where they can be compared. */
  readonly ranges: readonly string[];
  readonly updateVersion?: string;
  /** Set when vulnerabilities could not be checked for some installs, with the reason. */
  readonly vulnerabilityCheckGap?: string;
}

/** A registry that package lookups use: the default one, or the one a scope selects. */
export interface RegistrySource {
  /** Whether requests to it are signed in. The credential itself never leaves the host. */
  readonly hasCredential: boolean;
  /** The `.npmrc` key that declares it, which is what removing it deletes. */
  readonly key: string;
  /** Where it was declared, or why it is not declared at all. */
  readonly origin: { readonly editable: boolean; readonly label: string; readonly uri?: string };
  /**
   * The host of its address, never the address: a path can hold a token. The host works it out, so
   * the webview never has the address.
   */
  readonly place: string;
  readonly scope?: string;
}

export interface PackageManagerState {
  readonly includePrerelease: boolean;
  readonly lookupInProgress: boolean;
  /** Describes a package change in progress; write actions are unavailable meanwhile. */
  readonly operation?: string;
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  /** Registries in use, default first. */
  readonly sources: readonly RegistrySource[];
  /** The workspace `.npmrc` that sources are added to, as shown to the user. */
  readonly sourceTarget?: string;
  readonly status: 'error' | 'loading' | 'ready';
  readonly trusted: boolean;
  readonly warnings: readonly string[];
}

export interface SearchResultItem {
  readonly date?: string;
  readonly deprecated?: string;
  readonly description?: string;
  readonly id: string;
  readonly installedRanges: readonly string[];
  readonly installedProjects: readonly string[];
  readonly publisher?: string;
  readonly updateVersion?: string;
  readonly version: string;
}

export interface PackageVersionSummary {
  readonly deprecated: boolean;
  /**
   * For `@types/vscode`, the VS Code a version needs (`major.minor`) when that is later than a
   * project's `engines.vscode` allows. The version is still listed, marked, so it can be chosen.
   */
  readonly needsVsCode?: string;
  readonly prerelease: boolean;
  readonly tags: readonly string[];
  readonly version: string;
}

export interface PackageVersionDetails {
  readonly deprecated?: string;
  readonly dependencies: readonly { readonly name: string; readonly range: string }[];
  readonly description?: string;
  readonly homepage?: string;
  readonly keywords: readonly string[];
  readonly license?: string;
  readonly maintainers: readonly string[];
  readonly version: string;
  readonly vulnerabilities: readonly PackageVulnerability[];
}

export interface PackageDetails {
  /** The most restrictive `engines.vscode` among the projects, for a marked `@types/vscode` version. */
  readonly engineLimit?: { readonly allows: string; readonly project: string };
  readonly id: string;
  readonly selected?: PackageVersionDetails;
  /** Registry versions, newest first. */
  readonly versions: readonly PackageVersionSummary[];
}
