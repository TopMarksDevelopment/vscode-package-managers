/**
 * Serializable view data computed by the extension host. The webview renders these values as-is
 * rather than re-deriving package rules, so every decision has a single owner.
 */

export type VersionOrigin = 'central' | 'global' | 'project' | 'unspecified' | 'versionOverride';

export interface FileReference {
  readonly displayPath: string;
  readonly uri: string;
}

export interface PackageReference {
  readonly condition?: string;
  /** The file that declares the reference when it is not the project, such as Directory.Build.props. */
  readonly declaredIn?: FileReference;
  readonly id: string;
  /** A restore-breaking problem with the reference, such as NuGet error NU1008 or NU1010. */
  readonly issue?: string;
  readonly removeBlockedReason?: string;
  readonly updateBlockedReason?: string;
  /** The requested version or range after MSBuild property expansion. */
  readonly version?: string;
  /** The file that declares the version when it is not the project file. */
  readonly versionFile?: FileReference;
  readonly versionOrigin: VersionOrigin;
}

export interface ProjectSummary {
  /** Present when central package management applies to the project. */
  readonly centralPackagesFile?: FileReference;
  readonly name: string;
  readonly packages: readonly PackageReference[];
  readonly relativePath: string;
  readonly uri: string;
}

export type SourceProvenance = 'inherited' | 'unknown' | 'workspace';

export interface NugetSource {
  readonly actionBlockedReason?: string;
  readonly canRemove: boolean;
  readonly canToggle: boolean;
  /** Path of the configuration file whose declaration is in effect. */
  readonly declaredIn?: string;
  /** Path of the configuration file that disables the source, when it is disabled. */
  readonly disabledIn?: string;
  readonly enabled: boolean;
  readonly location: string;
  readonly name: string;
  readonly provenance: SourceProvenance;
  /** A farther configuration that also declares the source and applies if this one is removed. */
  readonly shadowedDeclaration?: string;
  readonly workspaceFolder: string;
  readonly workspaceFolderUri: string;
}

/**
 * A source as the view is told of it. `location` can hold a user name, a password or a token, and
 * only the host needs it, so the view gets `place` (the host of an address, or the folder of a local
 * source) in its stead.
 */
export type NugetSourceView = Omit<NugetSource, 'location'> & { readonly place: string };

export interface FeedSummary {
  readonly key: string;
  readonly kind: 'local' | 'remote';
  readonly name: string;
  /** Set when the feed cannot be queried; such feeds are listed but never searched. */
  readonly unsupportedReason?: string;
}

export type VulnerabilitySeverity = 'critical' | 'high' | 'low' | 'moderate' | 'unknown';

export interface PackageVulnerability {
  readonly advisoryUrl?: string;
  readonly severity: VulnerabilitySeverity;
}

export interface PackageDeprecation {
  readonly alternatePackage?: { readonly id: string; readonly range?: string };
  readonly message?: string;
  readonly reasons: readonly string[];
}

export interface PackageInstall {
  /** Held by the user, here or through a project sharing its lock (see `holds.ts`); bulk changes skip it. */
  readonly held?: 'here' | 'shared';
  /**
   * The feed that supplied the installed version when it cannot report vulnerabilities, so the
   * absence of an advisory says nothing about whether the version is safe.
   */
  readonly advisoriesUnavailableFrom?: string;
  readonly deprecation?: PackageDeprecation;
  readonly projectName: string;
  readonly projectUri: string;
  readonly reference: PackageReference;
  /** A newer version that this reference can be updated to. */
  readonly updateVersion?: string;
  readonly vulnerabilities: readonly PackageVulnerability[];
}

/** Who publishes a package, shown so the right package is chosen from similar IDs. */
export interface PackagePublisher {
  /** The feed's owner accounts, or the package's self-declared authors when the feed has none. */
  readonly name: string;
  /** The feed that reported `name` as its owners; absent when `name` is the declared authors. */
  readonly ownersFrom?: string;
  /** The feed reserves the package ID prefix for these owners. */
  readonly verified: boolean;
}

export type FeedLookupStatus = 'failed' | 'found' | 'notFound' | 'pending' | 'skipped';

export interface InstalledPackage {
  /** See `PackageInstall.advisoriesUnavailableFrom`; the first such feed across the installs. */
  readonly advisoriesUnavailableFrom?: string;
  readonly consolidationNeeded: boolean;
  /** The highest exact version already installed, the default target for consolidation. */
  readonly consolidationVersion?: string;
  readonly deprecated: boolean;
  readonly description?: string;
  readonly highestSeverity?: VulnerabilitySeverity;
  readonly iconKey?: string;
  readonly id: string;
  readonly installs: readonly PackageInstall[];
  readonly latestVersion?: string;
  readonly lookup: FeedLookupStatus;
  readonly lookupMessage?: string;
  readonly publisher?: PackagePublisher;
  readonly updateVersion?: string;
  /** Distinct requested versions in NuGet order. */
  readonly versions: readonly string[];
}

export interface PackageManagerState {
  readonly feeds: readonly FeedSummary[];
  readonly includePrerelease: boolean;
  readonly lookupInProgress: boolean;
  /** Describes a package or source change in progress; write actions are unavailable meanwhile. */
  readonly operation?: string;
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  readonly sources: readonly NugetSourceView[];
  readonly status: 'error' | 'loading' | 'ready';
  readonly trusted: boolean;
  readonly warnings: readonly string[];
}

export interface SearchResultItem {
  readonly deprecation?: PackageDeprecation;
  readonly description?: string;
  readonly feedName: string;
  readonly iconKey?: string;
  readonly id: string;
  readonly installedVersions: readonly string[];
  readonly publisher?: PackagePublisher;
  readonly totalDownloads?: number;
  readonly version: string;
  /** The most severe advisory for `version`, when the feed reports any. */
  readonly highestSeverity?: VulnerabilitySeverity;
}

export interface PackageVersionSummary {
  readonly deprecated: boolean;
  readonly feedName: string;
  readonly prerelease: boolean;
  readonly version: string;
  readonly vulnerable: boolean;
}

export interface PackageDependency {
  readonly id: string;
  /** The version constraint formatted for display, for example `>= 4.0.1`. */
  readonly range: string;
}

export interface PackageDependencyGroup {
  readonly dependencies: readonly PackageDependency[];
  readonly targetFramework?: string;
}

export interface PackageLicense {
  readonly expression?: string;
  readonly url?: string;
}

export interface PackageVersionDetails {
  readonly authors?: string;
  readonly dependencyGroups: readonly PackageDependencyGroup[];
  readonly deprecation?: PackageDeprecation;
  readonly description?: string;
  readonly feedName: string;
  readonly iconKey?: string;
  readonly license?: PackageLicense;
  readonly projectUrl?: string;
  readonly publisher?: PackagePublisher;
  readonly published?: string;
  /** False when the feed cannot report deprecation or vulnerability data at all. */
  readonly reportsAdvisories: boolean;
  readonly requireLicenseAcceptance: boolean;
  readonly tags: readonly string[];
  readonly title?: string;
  readonly totalDownloads?: number;
  readonly version: string;
  readonly vulnerabilities: readonly PackageVulnerability[];
}

export interface PackageDetails {
  readonly id: string;
  readonly selected?: PackageVersionDetails;
  /** Listed versions from every queried feed, newest first. */
  readonly versions: readonly PackageVersionSummary[];
}
