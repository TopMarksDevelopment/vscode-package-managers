import type { Dirent } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { isValidPackageId } from '../../shared/packageId';
import { ConcurrencyLimiter } from '../../../../../src/family/extension/concurrency';
import { compareVersions, isPrerelease, parseVersion } from '../packages/nugetVersion';
import type { Nuspec } from './nuspecParser';
import { parseNuspec } from './nuspecParser';
import type {
  FeedPackageVersion,
  FeedSearchPage,
  IconSource,
  PackageFeed,
  PackageVersionMetadata,
  SearchOptions,
} from './packageFeed';
import { readZipEntry, withRandomAccessFile } from './zipReader';

interface LocalPackageVersion {
  readonly nupkgPath?: string;
  readonly nuspecPath?: string;
  readonly version: string;
}

interface LocalPackage {
  readonly id: string;
  readonly versions: LocalPackageVersion[];
}

const MANIFEST_MAX_BYTES = 1024 * 1024;
const ICON_MAX_BYTES = 512 * 1024;
const MAX_ROOT_ENTRIES = 5000;

/**
 * A local folder source in either the flat (`id.version.nupkg`) or hierarchical
 * (`id/version/id.nuspec`) layout. Local folders carry no deprecation or vulnerability data.
 */
export class LocalFolderFeed implements PackageFeed {
  public readonly kind = 'local';
  public readonly reportsAdvisories = false;
  private listing:
    { readonly expires: number; readonly value: Promise<Map<string, LocalPackage>> } | undefined;
  private readonly manifests = new Map<string, Promise<Nuspec | undefined>>();
  private readonly reads = new ConcurrencyLimiter(8);

  public constructor(
    public readonly key: string,
    public readonly name: string,
    private readonly root: string,
    private readonly ttlMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {}

  public async search(query: string, options: SearchOptions): Promise<FeedSearchPage> {
    const needle = query.trim().toLowerCase();
    const matches = [...(await this.list()).values()]
      .filter((candidate) => needle.length === 0 || candidate.id.toLowerCase().includes(needle))
      .map((candidate) => ({
        candidate,
        latest: latestVersion(candidate.versions, options.includePrerelease),
      }))
      .filter(
        (match): match is { candidate: LocalPackage; latest: LocalPackageVersion } =>
          match.latest !== undefined,
      )
      .sort((left, right) => left.candidate.id.localeCompare(right.candidate.id));
    const results = await Promise.all(
      matches
        .slice(options.skip, options.skip + options.take)
        .map(async ({ candidate, latest }) => {
          const metadata = await this.metadata(candidate, latest);
          return {
            id: metadata?.id ?? candidate.id,
            version: latest.version,
            ...(metadata?.authors ? { authors: metadata.authors } : {}),
            ...((metadata?.description ?? metadata?.summary)
              ? { description: metadata.description ?? metadata.summary }
              : {}),
            ...(metadata?.iconSource ? { iconSource: metadata.iconSource } : {}),
          };
        }),
    );

    return { results, totalHits: matches.length };
  }

  public async getVersions(id: string): Promise<readonly FeedPackageVersion[] | undefined> {
    const localPackage = (await this.list()).get(id.toLowerCase());

    if (!localPackage) {
      return undefined;
    }

    return Promise.all(
      localPackage.versions.map(async (version) => {
        const metadata = await this.metadata(localPackage, version);
        return { listed: true, version: version.version, ...(metadata ? { metadata } : {}) };
      }),
    );
  }

  private list(): Promise<Map<string, LocalPackage>> {
    if (!this.listing || this.listing.expires <= this.now()) {
      const value = this.scan();
      this.listing = { expires: this.now() + this.ttlMs, value };
      value.catch(() => {
        this.listing = undefined;
      });
    }

    return this.listing.value;
  }

  private async scan(): Promise<Map<string, LocalPackage>> {
    const packages = new Map<string, LocalPackage>();
    const entries = (await readDirectory(this.root)).slice(0, MAX_ROOT_ENTRIES);
    const add = (id: string, version: LocalPackageVersion): void => {
      const key = id.toLowerCase();
      const existing = packages.get(key) ?? { id, versions: [] };

      if (
        !existing.versions.some(
          (candidate) => candidate.version.toLowerCase() === version.version.toLowerCase(),
        )
      ) {
        existing.versions.push(version);
      }

      packages.set(key, existing);
    };

    for (const entry of entries.filter((candidate) => candidate.isFile())) {
      const parsed = parseFlatPackageFileName(entry.name);

      if (parsed) {
        add(parsed.id, { nupkgPath: path.join(this.root, entry.name), version: parsed.version });
      }
    }

    await Promise.all(
      entries
        .filter((candidate) => candidate.isDirectory() && isValidPackageId(candidate.name))
        .map(async (directory) => {
          const packageDirectory = path.join(this.root, directory.name);
          const versionDirectories = (await readDirectory(packageDirectory)).filter(
            (candidate) => candidate.isDirectory() && parseVersion(candidate.name) !== undefined,
          );

          for (const versionDirectory of versionDirectories) {
            const versionPath = path.join(packageDirectory, versionDirectory.name);
            const files = await readDirectory(versionPath);
            const nuspec = files.find((file) => file.isFile() && /\.nuspec$/iu.test(file.name));
            const nupkg = files.find((file) => file.isFile() && isPackageFile(file.name));

            if (nuspec || nupkg) {
              add(directory.name, {
                version: versionDirectory.name,
                ...(nuspec ? { nuspecPath: path.join(versionPath, nuspec.name) } : {}),
                ...(nupkg ? { nupkgPath: path.join(versionPath, nupkg.name) } : {}),
              });
            }
          }
        }),
    );

    return packages;
  }

  private async metadata(
    localPackage: LocalPackage,
    version: LocalPackageVersion,
  ): Promise<PackageVersionMetadata | undefined> {
    const nuspec = await this.manifest(version);

    if (!nuspec) {
      return undefined;
    }

    const iconSource = this.embeddedIcon(localPackage, version, nuspec);
    return { ...nuspec.metadata, ...(iconSource ? { iconSource } : {}) };
  }

  private manifest(version: LocalPackageVersion): Promise<Nuspec | undefined> {
    const key = version.nuspecPath ?? version.nupkgPath ?? '';
    let manifest = this.manifests.get(key);

    if (!manifest) {
      manifest = this.reads.run(async () => {
        try {
          const xml = version.nuspecPath
            ? await readFile(version.nuspecPath, 'utf8')
            : version.nupkgPath
              ? await readNuspecFromPackage(version.nupkgPath)
              : undefined;
          return xml ? parseNuspec(xml) : undefined;
        } catch {
          return undefined;
        }
      });
      this.manifests.set(key, manifest);
    }

    return manifest;
  }

  private embeddedIcon(
    localPackage: LocalPackage,
    version: LocalPackageVersion,
    nuspec: Nuspec,
  ): IconSource | undefined {
    const packagePath = version.nupkgPath;
    const iconPath = nuspec.embeddedIcon?.replace(/\\/gu, '/').replace(/^\.\//u, '');

    if (!packagePath || !iconPath) {
      return undefined;
    }

    return {
      key: `local:${this.key}:${localPackage.id.toLowerCase()}:${version.version.toLowerCase()}`,
      load: () =>
        withRandomAccessFile(packagePath, (file) =>
          readZipEntry(file, (name) => sameZipPath(name, iconPath), ICON_MAX_BYTES),
        ),
    };
  }
}

/** Splits `Id.Version.nupkg` at the first dot where the remainder is a valid version. */
export function parseFlatPackageFileName(
  fileName: string,
): { id: string; version: string } | undefined {
  if (!isPackageFile(fileName)) {
    return undefined;
  }

  const stem = fileName.slice(0, -'.nupkg'.length);

  for (let index = stem.indexOf('.'); index !== -1; index = stem.indexOf('.', index + 1)) {
    const id = stem.slice(0, index);
    const version = stem.slice(index + 1);

    if (isValidPackageId(id) && parseVersion(version)) {
      return { id, version };
    }
  }

  return undefined;
}

function isPackageFile(fileName: string): boolean {
  return /\.nupkg$/iu.test(fileName) && !/\.symbols\.nupkg$/iu.test(fileName);
}

function latestVersion(
  versions: readonly LocalPackageVersion[],
  includePrerelease: boolean,
): LocalPackageVersion | undefined {
  return versions
    .map((version) => ({ parsed: parseVersion(version.version), version }))
    .filter(
      (
        candidate,
      ): candidate is {
        parsed: NonNullable<typeof candidate.parsed>;
        version: LocalPackageVersion;
      } => candidate.parsed !== undefined && (includePrerelease || !isPrerelease(candidate.parsed)),
    )
    .sort((left, right) => compareVersions(right.parsed, left.parsed))[0]?.version;
}

async function readNuspecFromPackage(packagePath: string): Promise<string | undefined> {
  const bytes = await withRandomAccessFile(packagePath, (file) =>
    readZipEntry(
      file,
      (name) => !name.includes('/') && /\.nuspec$/iu.test(name),
      MANIFEST_MAX_BYTES,
    ),
  );
  return bytes ? new TextDecoder().decode(bytes) : undefined;
}

function sameZipPath(entryName: string, iconPath: string): boolean {
  const target = iconPath.toLowerCase();
  let decoded = entryName;

  try {
    decoded = decodeURIComponent(entryName);
  } catch {
    // Package entry names are usually not percent-encoded.
  }

  return entryName.toLowerCase() === target || decoded.toLowerCase() === target;
}

async function readDirectory(directory: string): Promise<Dirent[]> {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch {
    return [];
  }
}
