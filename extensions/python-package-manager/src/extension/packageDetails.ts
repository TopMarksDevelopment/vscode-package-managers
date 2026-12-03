import type { PackageDetails, PackageVersionDetails } from '../shared/model';
import type { IndexVersion, ProjectInfo } from './pypi';
import { isPrerelease } from './versions';

/**
 * A package's details from its page of the index and, when PyPI's JSON API answered, its summary,
 * licence and links. The version shown is the one asked for when the index has it, else the newest
 * that is not yanked (a pre-release only with `includePrerelease`, or when there is nothing else).
 */
export function describePackage(
  id: string,
  name: string,
  versions: readonly IndexVersion[],
  info: ProjectInfo | undefined,
  chosen?: string,
  includePrerelease = false,
): PackageDetails {
  const selected =
    versions.find((entry) => entry.version === chosen) ??
    versions.find(
      (entry) => !entry.yanked && (includePrerelease || !isPrerelease(entry.version)),
    ) ??
    versions.find((entry) => !entry.yanked) ??
    versions[0];

  return {
    id,
    links: info?.links ?? [],
    name,
    versions: versions.map((entry) => ({
      prerelease: isPrerelease(entry.version),
      version: entry.version,
      yanked: entry.yanked,
    })),
    ...(info?.summary ? { description: info.summary } : {}),
    ...(info?.license ? { license: info.license } : {}),
    ...(selected ? { selected: versionDetails(selected) } : {}),
  };
}

function versionDetails(entry: IndexVersion): PackageVersionDetails {
  return {
    version: entry.version,
    wheel: entry.wheel,
    yanked: entry.yanked,
    ...(entry.published ? { published: entry.published } : {}),
    ...(entry.requiresPython ? { requiresPython: entry.requiresPython } : {}),
    ...(entry.yankedReason ? { yankedReason: entry.yankedReason } : {}),
  };
}

/** The newest version to name for a package: a release when there is one, else whatever is newest. */
export function latestVersion(versions: readonly IndexVersion[]): string | undefined {
  return (
    versions.find((entry) => !entry.yanked && !isPrerelease(entry.version)) ??
    versions.find((entry) => !entry.yanked) ??
    versions[0]
  )?.version;
}
