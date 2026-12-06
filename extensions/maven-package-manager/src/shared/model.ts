/**
 * Serializable view data computed by the extension host. The webview renders these values as-is
 * rather than re-deriving Maven's rules, so every decision has a single owner. Nothing here is a
 * path outside the workspace or an address: a remote POM is named by its coordinates only.
 */

/** A POM a value was read from, as the view names it. Only a workspace POM can be opened. */
export interface PomPlace {
  /** A workspace path (`lib/pom.xml`) or a remote POM's coordinates. */
  readonly label: string;
  /** 1-based, where the value is written. */
  readonly line?: number;
  /** The workspace POM's location, which Open asks the host for; absent for a remote POM. */
  readonly uri?: string;
}

/**
 * Where a version was set: written in the dependency (`literal`), a property, a parent's or this
 * project's `dependencyManagement` (`managed`), an imported BOM, or not known (`unknown`).
 */
export type OriginKind = 'bom' | 'literal' | 'managed' | 'property' | 'unknown';

export interface VersionOrigin {
  readonly kind: OriginKind;
  /** The one place a change would go: the property's definition, or the version as written. */
  readonly place?: PomPlace;
  /** Phrased: "property guava.version, pom.xml line 20". */
  readonly summary: string;
}

/**
 * What the lookup of an artifact on Maven Central found. An artifact is asked about in the
 * background when the view loads, or when it is searched for or opened; `skipped` is one that is
 * not asked about (a project of this workspace, or the user's settings say Central is not asked),
 * which is never the same as missing.
 */
export type LookupStatus = 'failed' | 'found' | 'notAsked' | 'notFound' | 'pending' | 'skipped';

/** CVSS's names, with `medium` shown as `moderate`, and a missing or unreadable one as `unknown`. */
export type VulnerabilitySeverity = 'critical' | 'high' | 'low' | 'moderate' | 'unknown';

/** One advisory that affects a version in use: the records of a vulnerability joined into one. */
export interface PackageVulnerability {
  readonly advisoryUrl?: string;
  /** The ids the same vulnerability is also known by. */
  readonly aliases: readonly string[];
  readonly cve?: string;
  readonly id: string;
  readonly severity: VulnerabilitySeverity;
  readonly title?: string;
}

export interface PackageInstall {
  /** Held by the user, here or through a project sharing its lock (see `holds.ts`); bulk changes skip it. */
  readonly held?: 'here' | 'shared';
  /**
   * Why this declaration's version is not changed here (a BOM, a parent outside the workspace, a
   * property used where the editor cannot see), phrased; absent when it can be.
   */
  readonly changeBlockedReason?: string;
  readonly classifier?: string;
  /** The `<dependency>` element. */
  readonly declaredAt: PomPlace;
  /** Declared by a parent and inherited; the parent's place. */
  readonly inheritedFrom?: PomPlace;
  readonly optional: boolean;
  readonly origin: VersionOrigin;
  /** Why there is no version, phrased; absent when there is one. */
  readonly problem?: string;
  /** "in profile x (on by default)", for a dependency only a profile declares. */
  readonly profile?: string;
  readonly projectName: string;
  readonly projectUri: string;
  /** Why this declaration is not removed here (it is inherited), phrased. */
  readonly removeBlockedReason?: string;
  readonly scope: string;
  /**
   * The other projects whose version the same edit changes (a property or a managed entry they
   * share), by name: a change to this one is confirmed naming them. Absent when it cannot change.
   */
  readonly sharedWith?: readonly string[];
  /** Shown only when it is not `jar`. */
  readonly type?: string;
  /**
   * Why no update could be looked for, so none is offered and none is ruled out: a version that is
   * a range or a snapshot or was not worked out, or an answer that failed. Never read as "up to date".
   */
  readonly updateGap?: string;
  /** The highest version above this one that may be offered. */
  readonly updateVersion?: string;
  /** The advisories that affect this version. */
  readonly vulnerabilities: readonly PackageVulnerability[];
  /**
   * Why this install could not be checked for vulnerabilities, so none is reported and none is ruled
   * out: never read as "safe".
   */
  readonly vulnerabilityGap?: string;
  /** The version once worked out; a range stays a range. */
  readonly version?: string;
  /** The version as written, when that differs (`${guava.version}`). */
  readonly written?: string;
}

/**
 * Whether the declarations of an artifact differ in version and to which one Consolidate moves them:
 * the highest in use. Versions of different flavours (`-jre` and `-android`) are different builds,
 * so they are not consolidated, and a range or a version not worked out is not compared.
 */
export type Consolidation =
  | { readonly kind: 'needed'; readonly version: string }
  | { readonly kind: 'unavailable'; readonly reason: string };

export interface InstalledPackage {
  readonly artifactId: string;
  readonly consolidation?: Consolidation;
  readonly groupId: string;
  /** The most severe vulnerability of any install, or none when no install has one. */
  readonly highestSeverity?: VulnerabilitySeverity;
  /** `groupId:artifactId`, which rows are grouped by. */
  readonly id: string;
  readonly installs: readonly PackageInstall[];
  readonly lookup: LookupStatus;
  readonly lookupMessage?: string;
  /** The highest update any install can move to. */
  readonly updateVersion?: string;
}

export interface ProjectSummary {
  /** The aggregator that lists it as a module, by name. */
  readonly aggregator?: string;
  /** `groupId:artifactId:version`, as worked out. */
  readonly coordinates?: string;
  readonly name: string;
  /** What bears on reading the project, phrased. */
  readonly notes: readonly string[];
  readonly packaging: string;
  /** Why it has no rows: a POM Maven would refuse. */
  readonly problem?: string;
  readonly relativePath: string;
  readonly uri: string;
}

/** Which of the user's own settings files a source is declared in. */
export type SettingsFileName = 'global' | 'user';

/**
 * One row of the Sources tab, phrased in the host. Nothing here is an address, a user name, a
 * password or a path: a source is named by the id the settings give it and shown by its host.
 */
export interface MavenSource {
  /** The last answer was a 401 or 403, phrased; dropped on Refresh and when trust changes. */
  readonly answered?: string;
  /** Whether a credential goes with its requests, as a place (never a value), or why none can. */
  readonly credential?: string;
  /** The settings file that declares it, which Open shows. */
  readonly file?: SettingsFileName;
  readonly key: string;
  readonly kind:
    'blocked' | 'central' | 'mirror' | 'pomRepositories' | 'repository' | 'settingsFile';
  /** Its host, or a phrase when there is none to show. */
  readonly location: string;
  readonly name: string;
  /** Where it comes from, in words. */
  readonly origin: string;
  /** Whether lookups ask it; when not, `reason` says why. */
  readonly queried: boolean;
  readonly reason?: string;
}

export interface PackageManagerState {
  readonly includePrerelease: boolean;
  /** The change under way, which the view says it is waiting for; absent when none is. */
  readonly operation?: string;
  /** Artifacts are still being asked about, so one without an update may not be done yet. */
  readonly lookupInProgress: boolean;
  /**
   * Where POMs and versions are asked, in words: `Maven Central`, or the ids and hosts of the
   * mirror and repositories the user's settings name.
   */
  readonly lookupPlace: string;
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  /** The Sources tab: the repositories asked, in order, then what is not asked and why. */
  readonly sources: readonly MavenSource[];
  readonly status: 'error' | 'loading' | 'ready';
  readonly trusted: boolean;
  readonly warnings: readonly string[];
}

/** One artifact Browse found: Maven Central has no search here, so it is the one typed in full. */
export interface SearchResultItem {
  readonly artifactId: string;
  readonly groupId: string;
  readonly id: string;
  readonly installedProjects: readonly string[];
  readonly installedVersions: readonly string[];
  /** The newest release Central names, else the highest version it lists. */
  readonly latest?: string;
}

export interface PackageVersionSummary {
  readonly prerelease: boolean;
  readonly version: string;
}

export interface PackageDetails {
  readonly artifactId: string;
  readonly groupId: string;
  readonly id: string;
  /** How many versions Central lists in all, of which `versions` are the newest. */
  readonly total: number;
  readonly latest?: string;
  readonly release?: string;
  /**
   * The family's request helper reads which version a details answer chose. Maven's details list
   * the versions and choose none, so it is never set.
   */
  readonly selected?: { readonly version: string };
  /** Newest first, at most 100. */
  readonly versions: readonly PackageVersionSummary[];
}
