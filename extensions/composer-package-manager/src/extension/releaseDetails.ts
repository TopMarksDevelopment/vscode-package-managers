import type { PackageDetails } from '../shared/model';
import { abandonedNotice } from './abandoned';
import type { PackageRelease } from './packagist';
import { compareVersionTextsDescending, isPrereleaseText } from './versions';

/** The release asked for, else the newest stable one, else the newest of all. */
export function describeReleases(
  id: string,
  releases: readonly PackageRelease[],
  requested: string | undefined,
): PackageDetails {
  const ordered = [...releases].sort((left, right) =>
    compareVersionTextsDescending(left.version, right.version),
  );
  const target =
    ordered.find((release) => release.version === requested) ??
    ordered.find((release) => !isPrereleaseText(release.version)) ??
    ordered[0];

  return {
    id,
    versions: ordered.map((release) => ({
      prerelease: isPrereleaseText(release.version),
      version: release.version,
    })),
    ...(target
      ? {
          selected: {
            keywords: target.keywords,
            requirements: target.requirements,
            version: target.version,
            ...(target.abandoned ? { abandoned: abandonedNotice(target.abandoned) } : {}),
            ...(target.description ? { description: target.description } : {}),
            ...(target.homepage ? { homepage: target.homepage } : {}),
            ...(target.license.length > 0 ? { license: target.license.join(', ') } : {}),
          },
        }
      : {}),
  };
}
