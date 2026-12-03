import { toErrorMessage } from '../../../../../src/family/extension/sourcePlace';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { FeedSummary, NugetSource } from '../../shared/model';
import { isAbortError } from '../../../../../src/family/extension/concurrency';
import type { NuGetVersion } from '../packages/nugetVersion';
import { compareVersions, normalizeVersion, parseVersion } from '../packages/nugetVersion';
import type { FeedRequestCache } from './httpClient';
import { LocalFolderFeed } from './localFolderFeed';
import { NugetV3Feed } from './nugetV3Feed';
import type {
  FeedSearchResult,
  PackageFeed,
  PackageOwnership,
  PackageVersionMetadata,
} from './packageFeed';

export type FeedFactory = (
  key: string,
  source: NugetSource,
) => PackageFeed | { readonly unsupportedReason: string };

export interface AggregatedSearchResult extends FeedSearchResult {
  readonly feedKey: string;
  readonly feedName: string;
}

export interface AggregatedSearch {
  readonly errors: readonly string[];
  readonly hasMore: boolean;
  readonly results: readonly AggregatedSearchResult[];
}

export interface AggregatedVersion {
  readonly feedKey: string;
  readonly feedName: string;
  readonly listed: boolean;
  readonly metadata?: PackageVersionMetadata;
  readonly parsed: NuGetVersion;
  readonly reportsAdvisories: boolean;
  readonly version: string;
}

export interface AggregatedPackage {
  readonly errors: readonly string[];
  readonly found: boolean;
  /** Versions from every feed, newest first; the first feed in source order wins duplicates. */
  readonly versions: readonly AggregatedVersion[];
}

interface ConfiguredFeed {
  readonly feed?: PackageFeed;
  readonly summary: FeedSummary;
}

export function createFeedFactory(requests: FeedRequestCache): FeedFactory {
  return (key, source) => {
    const location = source.location.trim();

    if (/^http:\/\//iu.test(location)) {
      return { unsupportedReason: 'Plain HTTP sources are not queried; use an HTTPS source.' };
    }

    if (/^https:\/\//iu.test(location)) {
      return /\/api\/v2\/?$/iu.test(new URL(location).pathname)
        ? {
            unsupportedReason: "NuGet V2 feeds are not supported; use the feed's V3 service index.",
          }
        : new NugetV3Feed(key, source.name, location, requests);
    }

    const folder = /^file:\/\//iu.test(location) ? fileURLToPath(location) : location;
    return path.isAbsolute(folder)
      ? new LocalFolderFeed(key, source.name, folder)
      : { unsupportedReason: 'The source location is not a URL or an absolute folder path.' };
  };
}

/** Queries every enabled source and merges the results in source order. */
export class PackageFeedService {
  private configured: readonly ConfiguredFeed[] = [];

  public constructor(private readonly createFeed: FeedFactory) {}

  public get summaries(): readonly FeedSummary[] {
    return this.configured.map((feed) => feed.summary);
  }

  public configure(sources: readonly NugetSource[]): readonly FeedSummary[] {
    const seen = new Set<string>();
    const configured: ConfiguredFeed[] = [];

    for (const source of sources.filter((candidate) => candidate.enabled)) {
      const key = feedKey(source.location);

      if (seen.has(key)) {
        continue;
      }

      seen.add(key);
      const feed = this.createFeed(key, source);

      configured.push(
        'unsupportedReason' in feed
          ? {
              summary: {
                key,
                kind: /^https?:/iu.test(source.location) ? 'remote' : 'local',
                name: source.name,
                unsupportedReason: feed.unsupportedReason,
              },
            }
          : { feed, summary: { key, kind: feed.kind, name: feed.name } },
      );
    }

    this.configured = configured;
    return this.summaries;
  }

  public async search(
    query: string,
    options: { feedKey?: string; includePrerelease: boolean; skip: number; take: number },
    signal?: AbortSignal,
  ): Promise<AggregatedSearch> {
    const feeds = this.queryableFeeds(options.feedKey);
    const settled = await Promise.allSettled(
      feeds.map((feed) =>
        feed.search(
          query,
          { includePrerelease: options.includePrerelease, skip: options.skip, take: options.take },
          signal,
        ),
      ),
    );
    throwIfAborted(signal);

    const seen = new Set<string>();
    const results: AggregatedSearchResult[] = [];
    const errors: string[] = [];
    let hasMore = false;

    settled.forEach((outcome, index) => {
      const feed = feeds[index] as PackageFeed;

      if (outcome.status === 'rejected') {
        errors.push(`${feed.name}: ${errorMessage(outcome.reason)}`);
        return;
      }

      const page = outcome.value;
      hasMore ||=
        page.totalHits === undefined
          ? page.results.length >= options.take
          : page.totalHits > options.skip + page.results.length;

      for (const result of page.results) {
        const key = result.id.toLowerCase();

        if (!seen.has(key)) {
          seen.add(key);
          results.push({ ...result, feedKey: feed.key, feedName: feed.name });
        }
      }
    });

    return { errors, hasMore, results };
  }

  public async getPackage(
    id: string,
    options: { minVersion?: NuGetVersion },
    signal?: AbortSignal,
  ): Promise<AggregatedPackage> {
    const feeds = this.queryableFeeds();
    const settled = await Promise.allSettled(
      feeds.map((feed) => feed.getVersions(id, options, signal)),
    );
    throwIfAborted(signal);

    const versions = new Map<string, AggregatedVersion>();
    const errors: string[] = [];
    let found = false;

    settled.forEach((outcome, index) => {
      const feed = feeds[index] as PackageFeed;

      if (outcome.status === 'rejected') {
        errors.push(`${feed.name}: ${errorMessage(outcome.reason)}`);
        return;
      }

      found ||= outcome.value !== undefined;

      for (const entry of outcome.value ?? []) {
        const parsed = parseVersion(entry.version);
        const key = parsed ? normalizeVersion(parsed).toLowerCase() : undefined;

        if (parsed && key && !versions.has(key)) {
          versions.set(key, {
            feedKey: feed.key,
            feedName: feed.name,
            listed: entry.listed,
            parsed,
            reportsAdvisories: feed.reportsAdvisories,
            version: entry.version,
            ...(entry.metadata ? { metadata: entry.metadata } : {}),
          });
        }
      }
    });

    return {
      errors,
      found,
      versions: [...versions.values()].sort((left, right) =>
        compareVersions(right.parsed, left.parsed),
      ),
    };
  }

  /**
   * Owners come only from the feed that supplied the package, never from another feed that happens
   * to share its ID: a private package must not borrow a public package's verified owner.
   */
  public async getOwnership(
    id: string,
    feedKey: string,
    signal?: AbortSignal,
  ): Promise<PackageOwnership | undefined> {
    const [feed] = this.queryableFeeds(feedKey);
    return feed?.getOwnership?.(id, signal);
  }

  private queryableFeeds(key?: string): PackageFeed[] {
    return this.configured
      .filter((feed) => key === undefined || feed.summary.key === key)
      .flatMap((feed) => (feed.feed ? [feed.feed] : []));
  }
}

/** Identifies a source by location so the same feed configured in several folders is queried once. */
/**
 * Names a feed, the same for the same address however it is written. The name goes to the view and
 * is kept in its saved state, and an address can hold a user name, a password or a token, so the
 * name is a digest of it, not the address.
 */
export function feedKey(location: string): string {
  const trimmed = location.trim();
  let normalised: string;

  if (/^https?:\/\//iu.test(trimmed)) {
    normalised = trimmed.replace(/\/+$/u, '').toLowerCase();
  } else {
    const resolved = path.resolve(/^file:\/\//iu.test(trimmed) ? fileURLToPath(trimmed) : trimmed);
    normalised = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  return `feed-${createHash('sha256').update(normalised).digest('hex').slice(0, 16)}`;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    const error = new Error('The operation was cancelled.');
    error.name = 'AbortError';
    throw error;
  }
}

function errorMessage(error: unknown): string {
  if (isAbortError(error)) {
    return 'The request was cancelled.';
  }

  return toErrorMessage(error);
}
