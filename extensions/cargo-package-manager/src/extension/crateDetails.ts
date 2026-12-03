import type { PackageDetails, PackageVersionDetails } from '../shared/model';
import type { CrateInfo, IndexVersion } from './cratesIo';
import { newestFirst } from './cratesIo';
import { isPrerelease } from './versions';

/**
 * A crate's details from its index file and, when the API answered, its description, links and
 * licences. The version shown is the one asked for when the index has it, else the newest release
 * that is not yanked (a pre-release only with `includePrerelease`, or when there is nothing else).
 */
export function describeCrate(
  id: string,
  versions: readonly IndexVersion[],
  info: CrateInfo | undefined,
  chosen?: string,
  includePrerelease = false,
): PackageDetails {
  const ordered = newestFirst(versions);
  const selected =
    ordered.find((entry) => entry.version === chosen) ??
    ordered.find((entry) => !entry.yanked && (includePrerelease || !isPrerelease(entry.version))) ??
    ordered.find((entry) => !entry.yanked) ??
    ordered[0];

  return {
    id,
    versions: ordered.map((entry) => ({
      prerelease: isPrerelease(entry.version),
      version: entry.version,
      yanked: entry.yanked,
    })),
    ...(info?.description ? { description: info.description } : {}),
    ...(info?.documentation ? { documentation: info.documentation } : {}),
    ...(info?.homepage ? { homepage: info.homepage } : {}),
    ...(info?.repository ? { repository: info.repository } : {}),
    ...(selected ? { selected: versionDetails(selected, info) } : {}),
  };
}

function versionDetails(entry: IndexVersion, info: CrateInfo | undefined): PackageVersionDetails {
  const license = info?.licenses.get(entry.version);

  return {
    dependencies: entry.dependencies,
    features: entry.features,
    version: entry.version,
    yanked: entry.yanked,
    ...(license ? { license } : {}),
    ...(entry.rustVersion ? { rustVersion: entry.rustVersion } : {}),
  };
}
