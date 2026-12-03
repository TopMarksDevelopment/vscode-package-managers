import type { PackageDetails, PackageVersionDetails, PackageVersionSummary } from '../shared/model';
import type { GoMod } from './goMod';
import type { ModuleListing } from './moduleProxy';
import { compareVersions, isPrerelease, isPseudoVersion } from './versions';

/** What the proxy said of one version, beyond its place in the list. */
export interface VersionFacts {
  readonly goVersion?: string;
  readonly published?: string;
}

/**
 * A module's details as the panel shows them: the versions (newest first, a pre-release only when
 * asked for or when it is the one chosen or in use, and a retracted one marked as such), whether the
 * module is deprecated, and the chosen version. `newestMod` is the `go.mod` of the newest version,
 * which is where Go reads retractions and a deprecation from; everything in it is the proxy's text,
 * cut to a length and shown as text.
 */
export function describeModule(
  id: string,
  listing: ModuleListing,
  options: {
    readonly facts?: VersionFacts;
    readonly includePrerelease: boolean;
    readonly inUse: readonly string[];
    readonly newestMod?: GoMod;
    readonly version?: string;
  },
): PackageDetails {
  const retracted = (version: string): boolean =>
    (options.newestMod?.retracts ?? []).some(
      (range) =>
        compareVersions(version, range.low) >= 0 && compareVersions(version, range.high) <= 0,
    );
  const chosen = options.version ?? listing.latest ?? listing.versions[0];
  const shown = new Set([...listing.versions, ...options.inUse]);
  const versions = [...shown]
    .filter(
      (version) =>
        options.includePrerelease ||
        !isPrerelease(version) ||
        version === chosen ||
        options.inUse.includes(version),
    )
    .sort((left, right) => compareVersions(right, left))
    .map((version): PackageVersionSummary => ({
      prerelease: isPrerelease(version),
      pseudo: isPseudoVersion(version),
      retracted: retracted(version),
      version,
    }));
  const selected: PackageVersionDetails | undefined =
    chosen === undefined
      ? undefined
      : {
          retracted: retracted(chosen),
          version: chosen,
          ...(options.facts?.goVersion === undefined ? {} : { goVersion: options.facts.goVersion }),
          ...(options.facts?.published === undefined ? {} : { published: options.facts.published }),
        };

  return {
    id,
    versions,
    ...(options.newestMod?.deprecated === undefined
      ? {}
      : { deprecated: options.newestMod.deprecated }),
    ...(selected ? { selected } : {}),
  };
}
