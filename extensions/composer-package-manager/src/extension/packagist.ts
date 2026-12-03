import { ConcurrencyLimiter, raceAbort } from '../../../../src/family/extension/concurrency';
import type { HttpClient, HttpResponse } from '../../../../src/family/extension/http';
import { isValidPackageName } from '../shared/names';
import type { Advisory } from './advisories';
import { severityOf } from './advisories';

/** Packagist asks clients to keep concurrency modest and to identify themselves. */
const MAX_PARALLEL_REQUESTS = 10;

const SEARCH_URL = 'https://packagist.org/search.json';
const METADATA_URL = 'https://repo.packagist.org/p2';
const ADVISORIES_URL = 'https://packagist.org/api/security-advisories/';

/** The names travel in the query string, so one request carries few enough to keep the URL short. */
export const ADVISORY_BATCH_SIZE = 50;

/** A lookup that found nothing, distinct from one that failed, so the UI can say which. */
export class NotFoundError extends Error {
  public constructor(what: string) {
    super(`${what} was not found on Packagist.`);
    this.name = 'NotFoundError';
  }
}

export interface SearchHit {
  /** `true`, or the replacement package's name. */
  readonly abandoned?: string | true;
  readonly description?: string;
  readonly downloads?: number;
  readonly id: string;
}

export interface SearchPage {
  readonly hits: readonly SearchHit[];
  readonly total: number;
}

/** One release of a package, as Packagist's v2 metadata describes it. */
export interface PackageRelease {
  readonly abandoned?: string | true;
  readonly description?: string;
  readonly homepage?: string;
  readonly keywords: readonly string[];
  readonly license: readonly string[];
  readonly requirements: readonly { readonly constraint: string; readonly name: string }[];
  readonly version: string;
}

/**
 * Packagist as a source of search results and release metadata. Responses are cached for the life of
 * the object, so a refresh that should see new releases creates a fresh one. It reads Packagist
 * only, and sends no credential: other repositories are read by `composerRepository.ts`.
 */
export class Packagist {
  private readonly limiter = new ConcurrencyLimiter(MAX_PARALLEL_REQUESTS);
  private readonly releases = new Map<string, Promise<readonly PackageRelease[]>>();

  public constructor(private readonly http: HttpClient) {}

  public async search(
    query: string,
    skip: number,
    size: number,
    signal?: AbortSignal,
  ): Promise<SearchPage> {
    const page = Math.floor(skip / size) + 1;
    const url = `${SEARCH_URL}?q=${encodeURIComponent(query)}&per_page=${String(size)}&page=${String(page)}`;

    return parseSearch(await this.get(url, 'The search', signal));
  }

  /** Every release Packagist lists for a package, in the order it serves them (newest first). */
  public packageReleases(name: string, signal?: AbortSignal): Promise<readonly PackageRelease[]> {
    if (!isValidPackageName(name)) {
      return Promise.reject(new Error(`${name} is not a valid Composer package name.`));
    }

    let entry = this.releases.get(name);

    if (!entry) {
      const [vendor, project] = name.split('/') as [string, string];
      const url = `${METADATA_URL}/${encodeURIComponent(vendor)}/${encodeURIComponent(project)}.json`;

      entry = this.get(url, name).then((body) => parseReleases(body, name));
      // A failure is not cached, so the next request tries again.
      entry.catch(() => this.releases.delete(name));
      this.releases.set(name, entry);
    }

    return raceAbort(entry, signal);
  }

  /** The package's releases, or undefined when Packagist does not list it. */
  public async findReleases(
    name: string,
    signal?: AbortSignal,
  ): Promise<readonly PackageRelease[] | undefined> {
    try {
      return await this.packageReleases(name, signal);
    } catch (error) {
      if (error instanceof NotFoundError) {
        return undefined;
      }

      throw error;
    }
  }

  /**
   * Packagist's advisories for up to ADVISORY_BATCH_SIZE packages, one entry per name asked about.
   * Packagist leaves out a name that has none, so a missing name is an empty list; an answer it
   * cannot read is an error, never an empty list. The advisories are returned as Packagist gave
   * them: deciding which apply to a locked version is `checkAdvisories`' job.
   */
  public async advisories(
    names: readonly string[],
    signal?: AbortSignal,
  ): Promise<Map<string, readonly Advisory[]>> {
    const unique = [...new Set(names)];

    if (unique.length === 0) {
      return new Map();
    }

    if (unique.length > ADVISORY_BATCH_SIZE) {
      throw new Error(
        `Advisories are requested for at most ${String(ADVISORY_BATCH_SIZE)} packages at a time.`,
      );
    }

    const invalid = unique.find((name) => !isValidPackageName(name));

    if (invalid !== undefined) {
      throw new Error(`${invalid} is not a valid Composer package name.`);
    }

    const query = unique.map((name) => `packages[]=${encodeURIComponent(name)}`).join('&');
    const what = 'the security advisories';
    let body: unknown;

    try {
      body = await this.get(`${ADVISORIES_URL}?${query}`, what, signal);
    } catch (error) {
      // A 404 here is the endpoint failing, not a package being absent.
      throw error instanceof NotFoundError
        ? new Error(`Packagist answered 404 for ${what}.`)
        : error;
    }

    return parseAdvisories(body, unique);
  }

  private async get(url: string, what: string, signal?: AbortSignal): Promise<unknown> {
    const response: HttpResponse = await this.limiter.run(() =>
      raceAbort(this.http(url, { signal }), signal),
    );

    if (response.status === 404) {
      throw new NotFoundError(what);
    }

    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Packagist answered ${String(response.status)} for ${what}.`);
    }

    return response.json();
  }
}

function parseSearch(body: unknown): SearchPage {
  const record = asRecord(body);
  const results = Array.isArray(record.results) ? record.results : [];

  return {
    hits: results.flatMap((entry): SearchHit[] => {
      const hit = asRecord(entry);

      return typeof hit.name === 'string'
        ? [
            {
              id: hit.name,
              ...(hit.abandoned === true || typeof hit.abandoned === 'string'
                ? { abandoned: hit.abandoned }
                : {}),
              ...(typeof hit.description === 'string' && hit.description
                ? { description: hit.description }
                : {}),
              ...(typeof hit.downloads === 'number' ? { downloads: hit.downloads } : {}),
            },
          ]
        : [];
    }),
    total: typeof record.total === 'number' ? record.total : results.length,
  };
}

function parseAdvisories(
  body: unknown,
  names: readonly string[],
): Map<string, readonly Advisory[]> {
  const root = asRecord(body);

  if (!('advisories' in root)) {
    throw new Error(
      'Packagist answered the security advisories in a form this manager does not read.',
    );
  }

  // PHP serves an empty `advisories` as a list, which `asRecord` reads as no names at all.
  const byName = asRecord(root.advisories);

  return new Map(
    names.map((name) => {
      const entries = Array.isArray(byName[name]) ? (byName[name] as unknown[]) : [];

      return [
        name,
        entries.flatMap((entry, index): Advisory[] =>
          typeof entry === 'object' && entry !== null && !Array.isArray(entry)
            ? [toAdvisory(entry as Record<string, unknown>, `${name}#${String(index)}`)]
            : [],
        ),
      ];
    }),
  );
}

/**
 * An advisory is kept even when a field is missing, because dropping it would hide it: with no
 * readable range it is reported as one that could not be checked, never as one that does not apply.
 */
function toAdvisory(entry: Record<string, unknown>, fallbackId: string): Advisory {
  return {
    affectedVersions: typeof entry.affectedVersions === 'string' ? entry.affectedVersions : '',
    id: firstText(entry.advisoryId, entry.remoteId) ?? fallbackId,
    severity: severityOf(entry.severity),
    title: firstText(entry.title) ?? 'Security advisory',
    ...(isWebLink(entry.link) ? { link: entry.link } : {}),
    ...(firstText(entry.cve) ? { cve: firstText(entry.cve) as string } : {}),
  };
}

function firstText(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === 'string' && value !== '');
}

/** The link is Packagist's data, shown as a link, so only a web address is let through. */
function isWebLink(value: unknown): value is string {
  return typeof value === 'string' && /^https?:\/\//iu.test(value);
}

export function parseReleases(body: unknown, name: string): readonly PackageRelease[] {
  const packages = asRecord(asRecord(body).packages);
  const raw = Array.isArray(packages[name]) ? (packages[name] as unknown[]) : [];

  return expandMinified(raw.map(asRecord)).flatMap((release): PackageRelease[] => {
    if (typeof release.version !== 'string') {
      return [];
    }

    const requirements = Object.entries(asRecord(release.require)).flatMap(
      ([required, constraint]) =>
        typeof constraint === 'string' ? [{ constraint, name: required }] : [],
    );

    return [
      {
        keywords: strings(release.keywords),
        license: strings(release.license),
        requirements,
        version: release.version,
        ...(release.abandoned === true ||
        (typeof release.abandoned === 'string' && release.abandoned)
          ? { abandoned: release.abandoned as string | true }
          : {}),
        ...(typeof release.description === 'string' && release.description
          ? { description: release.description }
          : {}),
        ...(typeof release.homepage === 'string' && release.homepage
          ? { homepage: release.homepage }
          : {}),
      },
    ];
  });
}

/**
 * Packagist's v2 metadata is minified: each release lists only what differs from the one before it,
 * and `"__unset"` removes a field the previous release had. Expanding it gives every release whole.
 */
export function expandMinified(
  minified: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  const expanded: Record<string, unknown>[] = [];
  let previous: Record<string, unknown> | undefined;

  for (const release of minified) {
    const next = Object.fromEntries(
      Object.entries({ ...previous, ...release }).filter(([, value]) => value !== '__unset'),
    );

    expanded.push(next);
    previous = next;
  }

  return expanded;
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
