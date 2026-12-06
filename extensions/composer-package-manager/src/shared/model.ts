/**
 * Serializable view data computed by the extension host. The webview renders these values as-is
 * rather than re-deriving package rules, so every decision has a single owner.
 */

export type DependencyKind = 'development' | 'runtime';

/** Packagist's CVSS names, with `medium` shown as `moderate` and a missing one as `unknown`. */
export type VulnerabilitySeverity = 'critical' | 'high' | 'low' | 'moderate' | 'unknown';

/**
 * How an update is made: `lock` moves the locked version within the declared constraint, and
 * `constraint` needs a new one. `unknown` is a constraint that cannot be read, which is left to a
 * lock-only update because that cannot rewrite it.
 */
export type UpdateRoute = 'constraint' | 'lock' | 'unknown';

/**
 * What aligning one package's constraint across projects comes to. Absent when there is nothing to
 * align; `unavailable` is a package that is left out, with the reason.
 */
export type Consolidation =
  | { readonly constraint: string; readonly kind: 'needed' }
  | { readonly kind: 'unavailable'; readonly reason: string };

/** What consolidating does to one install: moves it to a constraint, or holds it, with the reason. */
export type InstallConsolidation =
  | { readonly constraint: string; readonly kind: 'move' }
  | { readonly kind: 'hold'; readonly reason: string };

export interface PackageVulnerability {
  readonly advisoryUrl?: string;
  readonly cve?: string;
  /** Packagist's advisory id (`PKSA-...`), which is what one advisory is counted by. */
  readonly id: string;
  readonly severity: VulnerabilitySeverity;
  readonly title?: string;
}

/**
 * What the lookup for a package found. `skipped` is a package this phase cannot ask Packagist
 * about, which is never the same as it being missing.
 */
export type LookupStatus = 'failed' | 'found' | 'notFound' | 'pending' | 'skipped';

export interface DependencyReference {
  /** The phrased abandonment notice, when the lockfile marks the package abandoned. */
  readonly abandoned?: string;
  /** Why no change can be made to this declaration, for example that two sections declare it. */
  readonly changeBlockedReason?: string;
  /** The constraint exactly as `composer.json` declares it, for example `^1.2` or `~2.0.1`. */
  readonly constraint: string;
  readonly description?: string;
  readonly kind: DependencyKind;
  /** The locked version, whether or not it can be ordered (`dev-main` is shown but has no baseline). */
  readonly locked?: string;
  /** A package whose lock entry is a local path: listed, never offered an update or checked. */
  readonly local: boolean;
  readonly name: string;
  /** The version later phases compare against: the locked release, and only that. */
  readonly baseline?: string;
  /** Why the row has no baseline, or why its lock is out of date, when either is so. */
  readonly note?: string;
}

export interface ProjectSummary {
  /**
   * What is true of the project but does not bear on changing a package: its platform requirements
   * (shown on the project, never as packages) and where it is used. The details show them behind
   * one button, since every package of the project would otherwise repeat them.
   */
  readonly about: readonly string[];
  readonly hasLock: boolean;
  readonly name: string;
  /** What bears on a change: that there is no lock, or that requirements are merged in. */
  readonly notes: readonly string[];
  /** The project switches Packagist off, so nothing here is looked up there. */
  readonly packagistDisabled: boolean;
  readonly packages: readonly DependencyReference[];
  readonly relativePath: string;
  readonly uri: string;
}

/**
 * One place packages can come from, as the Sources tab shows it: Packagist or a declared
 * repository. Only the id, the type and where it is are kept, never the address, which can hold a
 * credential; `hasCredential` says only that `auth.json` or `COMPOSER_AUTH` names its host.
 */
export interface RepositorySource {
  /** The credential for the repository's host exists, and so would be sent to it and to nothing else. */
  readonly hasCredential: boolean;
  /** Packagist only: whether any project uses it. */
  readonly enabled?: boolean;
  /** What `composer config repositories.<id>` names; absent for an unnamed list entry. */
  readonly id?: string;
  /** A workspace repository that is not applied because the workspace is not trusted. */
  readonly ignored?: boolean;
  readonly key: string;
  /** `only`, `exclude` and `canonical`, phrased, when the repository sets any. */
  readonly options?: string;
  /** The host of its address, or the folder of a local repository: nothing a credential could be in. */
  readonly place?: string;
  /** The project that declares it; absent for Packagist and for the global `config.json`. */
  readonly project?: { readonly name: string; readonly uri: string };
  /** Whether lookups can ask it; when not, `reason` says why. */
  readonly queried: boolean;
  readonly reason?: string;
  /** Why this view cannot remove it, which leaves Open as the way to change it; absent when it can. */
  readonly removeBlockedReason?: string;
  readonly scope: 'default' | 'global' | 'project';
  readonly type: string;
}

export interface PackageInstall {
  /** Held by the user, here or through a project sharing its lock (see `holds.ts`); bulk changes skip it. */
  readonly held?: 'here' | 'shared';
  readonly baseline?: string;
  /** Why this install cannot be installed over, updated or removed, which no setting changes. */
  readonly changeBlockedReason?: string;
  readonly consolidation?: InstallConsolidation;
  readonly constraint: string;
  readonly kind: DependencyKind;
  readonly local: boolean;
  readonly locked?: string;
  readonly note?: string;
  readonly projectName: string;
  readonly projectUri: string;
  /** Why no update could be looked for, so none is offered and none is ruled out. */
  readonly updateGap?: string;
  /** What to know before the update is made, for example that it needs a new constraint. */
  readonly updateNote?: string;
  /** How the update is made, so a bulk update can leave out what needs a new constraint. */
  readonly updateRoute?: UpdateRoute;
  /** A newer release than the baseline, whether or not the declared constraint allows it. */
  readonly updateVersion?: string;
  /** Advisories whose affected versions include the baseline. */
  readonly vulnerabilities: readonly PackageVulnerability[];
  /** Why this install could not be fully checked for vulnerabilities; never read as "safe". */
  readonly vulnerabilityGap?: string;
}

export interface InstalledPackage {
  /** The phrased abandonment notice, from Packagist when it was reached, else from the lock. */
  readonly abandoned?: string;
  readonly consolidation?: Consolidation;
  readonly description?: string;
  readonly highestSeverity?: VulnerabilitySeverity;
  readonly id: string;
  readonly installs: readonly PackageInstall[];
  readonly lookup: LookupStatus;
  readonly lookupMessage?: string;
  /** The highest update any install can move to. */
  readonly updateVersion?: string;
}

export interface PackageManagerState {
  /** Why no change can be made at all, such as Composer being missing; trust has its own flag. */
  readonly changesBlockedReason?: string;
  readonly includePrerelease: boolean;
  /** Packagist is still being asked, so a package without an update or advisory may not be done. */
  readonly lookupInProgress: boolean;
  /** What is being changed now, so a second change is not started and the buttons say why they wait. */
  readonly operation?: string;
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  readonly sources: readonly RepositorySource[];
  readonly status: 'error' | 'loading' | 'ready';
  readonly trusted: boolean;
  readonly warnings: readonly string[];
}

export interface SearchResultItem {
  readonly abandoned?: string;
  readonly description?: string;
  readonly downloads?: number;
  readonly id: string;
  readonly installedProjects: readonly string[];
  readonly installedVersions: readonly string[];
}

export interface PackageVersionSummary {
  readonly prerelease: boolean;
  readonly version: string;
}

export interface PackageVersionDetails {
  readonly abandoned?: string;
  readonly description?: string;
  readonly homepage?: string;
  readonly keywords: readonly string[];
  readonly license?: string;
  /** What this version requires, platform requirements (`php`, `ext-*`) included. */
  readonly requirements: readonly { readonly constraint: string; readonly name: string }[];
  readonly version: string;
}

export interface PackageDetails {
  readonly id: string;
  readonly selected?: PackageVersionDetails;
  /** Packagist releases, newest first. */
  readonly versions: readonly PackageVersionSummary[];
}
