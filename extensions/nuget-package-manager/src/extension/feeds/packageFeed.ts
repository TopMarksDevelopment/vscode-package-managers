import type { PackageDeprecation, PackageVulnerability } from '../../shared/model';
import type { NuGetVersion } from '../packages/nugetVersion';

/** Loads an icon's bytes on demand; the key identifies the icon for caching and rendering. */
export interface IconSource {
  readonly key: string;
  load(signal?: AbortSignal): Promise<Uint8Array | undefined>;
}

export interface FeedDependency {
  readonly id: string;
  readonly range?: string;
}

export interface FeedDependencyGroup {
  readonly dependencies: readonly FeedDependency[];
  readonly targetFramework?: string;
}

export interface PackageVersionMetadata {
  readonly authors?: string;
  readonly dependencyGroups: readonly FeedDependencyGroup[];
  readonly deprecation?: PackageDeprecation;
  readonly description?: string;
  readonly iconSource?: IconSource;
  readonly id: string;
  readonly licenseExpression?: string;
  /** The path of a license file inside the package, when the package embeds its license. */
  readonly licenseFile?: string;
  readonly licenseUrl?: string;
  readonly projectUrl?: string;
  readonly published?: string;
  readonly requireLicenseAcceptance: boolean;
  readonly summary?: string;
  readonly tags: readonly string[];
  readonly title?: string;
  readonly version: string;
  readonly vulnerabilities: readonly PackageVulnerability[];
}

export interface FeedPackageVersion {
  readonly listed: boolean;
  readonly metadata?: PackageVersionMetadata;
  readonly version: string;
}

export interface FeedSearchResult {
  readonly authors?: string;
  readonly deprecation?: PackageDeprecation;
  readonly description?: string;
  readonly iconSource?: IconSource;
  readonly id: string;
  /** The feed accounts that own the package, which unlike `authors` the publisher cannot choose. */
  readonly owners?: string;
  readonly totalDownloads?: number;
  readonly verified?: boolean;
  readonly version: string;
  /** Absent when the feed's search does not report advisories. */
  readonly vulnerabilities?: readonly PackageVulnerability[];
}

export interface PackageOwnership {
  readonly owners: string;
  /** The feed reserves the package ID prefix for these owners. */
  readonly verified: boolean;
}

export interface FeedSearchPage {
  readonly results: readonly FeedSearchResult[];
  readonly totalHits?: number;
}

export interface SearchOptions {
  readonly includePrerelease: boolean;
  readonly skip: number;
  readonly take: number;
}

export interface VersionQueryOptions {
  /** Versions below this may be omitted, which lets remote feeds skip older registration pages. */
  readonly minVersion?: NuGetVersion;
}

/**
 * A package source that can be queried. Capabilities are explicit: a feed that cannot report
 * deprecation or vulnerability data says so instead of returning empty results.
 */
export interface PackageFeed {
  readonly key: string;
  readonly kind: 'local' | 'remote';
  readonly name: string;
  readonly reportsAdvisories: boolean;
  /** Resolves undefined when the feed does not contain the package. */
  getVersions(
    id: string,
    options: VersionQueryOptions,
    signal?: AbortSignal,
  ): Promise<readonly FeedPackageVersion[] | undefined>;
  search(query: string, options: SearchOptions, signal?: AbortSignal): Promise<FeedSearchPage>;
  /**
   * Present only on feeds that can report owner accounts. Resolves undefined when this feed does not
   * report owners for the package.
   */
  getOwnership?(id: string, signal?: AbortSignal): Promise<PackageOwnership | undefined>;
}
