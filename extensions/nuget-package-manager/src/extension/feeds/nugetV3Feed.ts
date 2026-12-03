import { raceAbort } from '../../../../../src/family/extension/concurrency';
import type { AddressPlace } from '../../../../../src/family/extension/localHosts';
import { compareVersions, parseVersion } from '../packages/nugetVersion';
import {
  asArray,
  asHttpsLink,
  asLink,
  asNameList,
  asNumber,
  asRecord,
  asTags,
  asText,
  optional,
  parseDeprecation,
  parseVulnerabilities,
} from './feedData';
import type { FeedRequestCache } from './httpClient';
import { FeedRequestError } from './httpClient';
import type {
  FeedDependencyGroup,
  FeedPackageVersion,
  FeedSearchPage,
  FeedSearchResult,
  IconSource,
  PackageFeed,
  PackageOwnership,
  PackageVersionMetadata,
  SearchOptions,
  VersionQueryOptions,
} from './packageFeed';

interface ServiceResources {
  /** Where the service index's chain was bound to; every address it names is held to it. */
  readonly place?: AddressPlace;
  readonly registrations?: string;
  readonly search: readonly string[];
}

const SEARCH_TYPES = [
  'SearchQueryService/3.5.0',
  'SearchQueryService/3.0.0-rc',
  'SearchQueryService/3.0.0-beta',
  'SearchQueryService',
];
// SemVer 2.0.0 registration hives come first so packages such as 1.0.0+build are not hidden.
const REGISTRATION_TYPES = [
  'RegistrationsBaseUrl/3.6.0',
  'RegistrationsBaseUrl/Versioned',
  'RegistrationsBaseUrl/3.4.0',
  'RegistrationsBaseUrl/3.0.0-rc',
  'RegistrationsBaseUrl/3.0.0-beta',
  'RegistrationsBaseUrl',
];
const ICON_MAX_BYTES = 512 * 1024;
const UNLISTED_PUBLISH_YEAR = '1900';

/** A NuGet V3 feed queried anonymously over HTTPS. */
export class NugetV3Feed implements PackageFeed {
  public readonly kind = 'remote';
  public readonly reportsAdvisories = true;
  private serviceResources: Promise<ServiceResources> | undefined;

  public constructor(
    public readonly key: string,
    public readonly name: string,
    private readonly serviceIndexUrl: string,
    private readonly requests: FeedRequestCache,
  ) {}

  public async search(
    query: string,
    options: SearchOptions,
    signal?: AbortSignal,
  ): Promise<FeedSearchPage> {
    const { place, search } = await this.resources(signal);
    let lastError: unknown;

    // nuget.org advertises several search replicas; try the next one if a replica fails.
    for (const endpoint of search) {
      const url = new URL(endpoint);
      url.searchParams.set('q', query);
      url.searchParams.set('skip', String(options.skip));
      url.searchParams.set('take', String(options.take));
      url.searchParams.set('prerelease', String(options.includePrerelease));
      url.searchParams.set('semVerLevel', '2.0.0');

      try {
        const page = asRecord(await this.requests.getJson(url.toString(), signal, place));
        const results = asArray(page?.data).flatMap((entry) => this.readSearchResult(entry));
        const totalHits = asNumber(page?.totalHits);
        return { results, ...(totalHits === undefined ? {} : { totalHits }) };
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }

        lastError = error;
      }
    }

    throw lastError ?? new FeedRequestError(`${this.name} does not provide a search service.`);
  }

  /**
   * Registration metadata carries only the self-declared authors, so owners and prefix verification
   * come from an exact `packageid:` search. Feeds whose search omits owners report none.
   */
  public async getOwnership(
    id: string,
    signal?: AbortSignal,
  ): Promise<PackageOwnership | undefined> {
    const page = await this.search(
      `packageid:${id}`,
      { includePrerelease: true, skip: 0, take: 1 },
      signal,
    );
    const match = page.results.find((result) => result.id.toLowerCase() === id.toLowerCase());
    return match?.owners ? { owners: match.owners, verified: match.verified === true } : undefined;
  }

  public async getVersions(
    id: string,
    options: VersionQueryOptions,
    signal?: AbortSignal,
  ): Promise<readonly FeedPackageVersion[] | undefined> {
    const { place, registrations } = await this.resources(signal);

    if (!registrations) {
      throw new FeedRequestError(`${this.name} does not provide package metadata.`);
    }

    const index = asRecord(
      await this.requests.getJson(
        `${registrations}${encodeURIComponent(id.toLowerCase())}/index.json`,
        signal,
        place,
      ),
    );

    if (!index) {
      return undefined;
    }

    const pages = await Promise.all(
      asArray(index.items)
        .map(asRecord)
        .filter((page): page is Record<string, unknown> => page !== undefined)
        .filter((page) => pageMayContainNewer(page, options))
        .map(async (page) => {
          if (Array.isArray(page.items)) {
            return page.items;
          }

          const pageUrl = asHttpsLink(page['@id']);
          return pageUrl
            ? asArray(asRecord(await this.requests.getJson(pageUrl, signal, place))?.items)
            : [];
        }),
    );

    return pages.flat().flatMap((leaf) => this.readRegistrationLeaf(leaf));
  }

  /**
   * Resolved once per feed instance, including failures, so a broken feed fails fast for every
   * package lookup; feeds are recreated on refresh, which retries it.
   */
  private resources(signal?: AbortSignal): Promise<ServiceResources> {
    this.serviceResources ??= this.loadResources();
    return raceAbort(this.serviceResources, signal);
  }

  private async loadResources(): Promise<ServiceResources> {
    const { json, place } = await this.requests.getPlacedJson(this.serviceIndexUrl);
    const index = asRecord(json);

    if (!index) {
      throw new FeedRequestError(
        `${this.name} has no NuGet V3 service index at ${new URL(this.serviceIndexUrl).host}.`,
      );
    }

    const resources = asArray(index.resources).map(asRecord);
    const endpoints = (types: readonly string[]): string[] =>
      types.flatMap((type) =>
        resources
          .filter((resource) => resource?.['@type'] === type)
          .map((resource) => asHttpsLink(resource?.['@id']))
          .filter((url): url is string => url !== undefined),
      );
    const registration = endpoints(REGISTRATION_TYPES)[0];

    return {
      ...(place === undefined ? {} : { place }),
      search: [...new Set(endpoints(SEARCH_TYPES))],
      ...(registration
        ? { registrations: registration.endsWith('/') ? registration : `${registration}/` }
        : {}),
    };
  }

  private readSearchResult(entry: unknown): FeedSearchResult[] {
    const record = asRecord(entry);
    const id = asText(record?.id, 100);
    const version = asText(record?.version, 100);

    if (!record || !id || !version) {
      return [];
    }

    const description = asText(record.description) ?? asText(record.summary);
    const authors = asNameList(record.authors);
    const owners = asNameList(record.owners);
    const totalDownloads = asNumber(record.totalDownloads);
    const iconSource = this.iconSource(record.iconUrl);
    const deprecation = parseDeprecation(record.deprecation);

    return [
      {
        id,
        version,
        ...(authors ? { authors } : {}),
        ...(deprecation ? { deprecation } : {}),
        ...(description ? { description } : {}),
        ...(iconSource ? { iconSource } : {}),
        ...(owners ? { owners } : {}),
        ...(totalDownloads === undefined ? {} : { totalDownloads }),
        ...(typeof record.verified === 'boolean' ? { verified: record.verified } : {}),
        ...(Array.isArray(record.vulnerabilities)
          ? { vulnerabilities: parseVulnerabilities(record.vulnerabilities) }
          : {}),
      },
    ];
  }

  private readRegistrationLeaf(leaf: unknown): FeedPackageVersion[] {
    const entry = asRecord(asRecord(leaf)?.catalogEntry);
    const id = asText(entry?.id, 100);
    const version = asText(entry?.version, 100);

    if (!entry || !id || !version || !parseVersion(version)) {
      return [];
    }

    const published = asText(entry.published, 100);
    const listed = entry.listed !== false && !published?.startsWith(UNLISTED_PUBLISH_YEAR);
    const metadata: PackageVersionMetadata = {
      dependencyGroups: readDependencyGroups(entry.dependencyGroups),
      id,
      requireLicenseAcceptance: entry.requireLicenseAcceptance === true,
      tags: asTags(entry.tags),
      version,
      vulnerabilities: parseVulnerabilities(entry.vulnerabilities),
      ...optional('authors', asNameList(entry.authors)),
      ...optional('deprecation', parseDeprecation(entry.deprecation)),
      ...optional('description', asText(entry.description)),
      ...optional('iconSource', this.iconSource(entry.iconUrl)),
      ...optional('licenseExpression', asText(entry.licenseExpression, 500)),
      ...optional('licenseUrl', asLink(entry.licenseUrl)),
      ...optional('projectUrl', asLink(entry.projectUrl)),
      ...optional('published', listed ? published : undefined),
      ...optional('summary', asText(entry.summary)),
      ...optional('title', asText(entry.title, 200)),
    };

    return [{ listed, metadata, version }];
  }

  private iconSource(value: unknown): IconSource | undefined {
    const url = asHttpsLink(value);
    return url
      ? {
          key: url,
          // Named by the feed, so never nearer than its service index was.
          load: async (signal) =>
            this.requests.getBytes(
              url,
              ICON_MAX_BYTES,
              signal,
              (await this.resources(signal)).place,
            ),
        }
      : undefined;
  }
}

function pageMayContainNewer(page: Record<string, unknown>, options: VersionQueryOptions): boolean {
  const upper = parseVersion(asText(page.upper, 100) ?? '');
  return !options.minVersion || !upper || compareVersions(upper, options.minVersion) >= 0;
}

function readDependencyGroups(value: unknown): FeedDependencyGroup[] {
  return asArray(value).flatMap((group): FeedDependencyGroup[] => {
    const record = asRecord(group);

    if (!record) {
      return [];
    }

    const targetFramework = asText(record.targetFramework, 200);
    const dependencies = asArray(record.dependencies).flatMap((dependency) => {
      const dependencyRecord = asRecord(dependency);
      const id = asText(dependencyRecord?.id, 100);
      const range = asText(dependencyRecord?.range, 200);
      return id ? [{ id, ...(range ? { range } : {}) }] : [];
    });

    return [{ dependencies, ...(targetFramework ? { targetFramework } : {}) }];
  });
}
