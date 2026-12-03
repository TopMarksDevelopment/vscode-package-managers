import { ConcurrencyLimiter, raceAbort } from '../../../../src/family/extension/concurrency';
import type { HttpClient, HttpResponse } from '../../../../src/family/extension/http';
import type { PackageScore } from '../shared/model';
import { isValidPackageName, isValidVersion } from '../shared/names';
import type { Advisory } from './advisories';
import { isAdvisoryId, parseAdvisory } from './advisories';
import { isPubDev, PUB_DEV } from './hostedUrl';
import type { PubCredentials } from './pubTokens';
import { compareVersionText } from './versions';

/** The repository specification's media type; pub.dev answers it as `application/json`. */
const PUB_V2 = 'application/vnd.pub.v2+json';
const MAX_PARALLEL_REQUESTS = 10;
/** More versions than any package has published; past it the listing says it was cut. */
const MAX_VERSIONS = 10_000;
/**
 * The most versions kept across every listing at once. A repository in a trusted workspace chooses
 * what it lists, and 1,000 packages of 10,000 versions each would be gigabytes; a real workspace
 * keeps a few thousand. Past it a listing is refused, with the reason, until Refresh.
 */
export const MAX_TOTAL_VERSIONS = 100_000;
/** pub.dev's completion data holds 20,000 names; more than that is not read. */
const MAX_COMPLETION_NAMES = 100_000;
/** pub.dev's API page asks for its completion data to be kept for 8 hours. */
const COMPLETION_LIFETIME_MS = 8 * 60 * 60 * 1000;
/** More advisories than any package has; past it the answer is not the whole, and says so. */
const MAX_ADVISORIES = 200;
const MAX_TEXT = 1000;
/** Longer than any SDK constraint a pubspec holds; one is kept for every version of a listing. */
const MAX_CONSTRAINT_TEXT = 128;
const MAX_TAGS = 100;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * Which tokens may be sent: none in an untrusted workspace (decision 13), else the user's own.
 * Until the first is given, a client sends none and reads answers as a trusted one would.
 */
export interface CredentialAccess {
  readonly credentials: PubCredentials;
  readonly trusted: boolean;
}

export class NotFoundError extends Error {
  public constructor(name: string, host: string) {
    super(`${name} was not found on ${host}.`);
    this.name = 'NotFoundError';
  }
}

/** One version of a listing, from what the repository says of it. */
export interface RepositoryVersion {
  /** Its pubspec's `description`, as text. */
  readonly description?: string;
  /** Its pubspec's `environment.flutter`, as written. */
  readonly flutter?: string;
  readonly published?: string;
  readonly retracted: boolean;
  /** Its pubspec's `environment.sdk`, as written. */
  readonly sdk?: string;
  readonly version: string;
}

/**
 * What a repository's own advisories endpoint said of a package. `incomplete` is an answer that
 * cannot be taken as the whole: more records than are read, or one that could not be read. The
 * package is then unchecked, never "no vulnerabilities".
 */
export interface RepositoryAdvisories {
  readonly advisories: readonly Advisory[];
  readonly incomplete: boolean;
}

export interface Listing {
  /** When the repository last changed the package's advisories; it serves them when set. */
  readonly advisoriesUpdated?: string;
  readonly discontinued?: { readonly replacedBy?: string };
  /** The repository's `latest`, when it names a version of the list. */
  readonly latest?: string;
  /** The listing held more versions than are read, so a version may be missing. */
  readonly truncated: boolean;
  /** Newest first, by pub_semver's order. */
  readonly versions: readonly RepositoryVersion[];
}

/**
 * The repositories as this version reads them (the hosted repository specification, v2): a
 * package's listing and advisories from any repository a route names, and from pub.dev only, its
 * score and its name completion data. A token of the user's goes only with a listing or advisories
 * request that the token rule allows (`RepositoryToken.authorizationFor`), and such a request
 * follows no redirect. `archive_url` is never fetched, and a name is checked against pub's rule
 * before it becomes part of an address. An answer is kept, by whether a token went with it, until
 * `expire` (Refresh) or a change of tokens or trust; a failure is not kept.
 */
export class PubRepositories {
  /** What a repository said of the token sent to it, phrased, until Refresh or a change of tokens. */
  private readonly accessProblems = new Map<string, string>();
  private access: CredentialAccess | undefined;
  private readonly advisoryLists = new Map<string, Promise<RepositoryAdvisories>>();
  private completion:
    { readonly at: number; readonly names: Promise<readonly string[]> } | undefined;
  private readonly limiter = new ConcurrencyLimiter(MAX_PARALLEL_REQUESTS);
  private readonly listings = new Map<string, Promise<Listing>>();
  private readonly scores = new Map<string, Promise<PackageScore>>();
  /** How many versions the kept listings hold, so the next one can be refused past the cap. */
  private versionsKept = 0;

  public constructor(
    private readonly http: HttpClient,
    private readonly now: () => number = Date.now,
  ) {}

  /** `GET <hosted-url>/api/packages/<name>` of the repository at a normalised address. */
  public listing(url: string, name: string, signal?: AbortSignal): Promise<Listing> {
    const request = apiUrl(url, `api/packages/${encodeURIComponent(name)}`);
    const key = `${url}\n${name}\n${this.authorizationFor(url, request) ? 'token' : 'none'}`;

    return this.cached(this.listings, key, name, signal, async () => {
      const response = await this.get(request, name, 'listing', url);

      const listing = parseListing(await body(response, name), name);

      if (this.versionsKept + listing.versions.length > MAX_TOTAL_VERSIONS) {
        throw new Error(
          `The repositories have listed more than ${MAX_TOTAL_VERSIONS.toLocaleString('en-GB')} versions in all, so the listing of ${name} is not kept. Refresh to start again.`,
        );
      }

      this.versionsKept += listing.versions.length;
      return listing;
    });
  }

  /**
   * `GET <hosted-url>/api/packages/<name>/advisories` of a repository at a normalised address: OSV
   * records, read with the Pub reader. Asked only of a repository whose listing advertises it, and
   * in a trusted workspace; the caller decides both. Nothing in an answer is ever asked for: an id,
   * an alias or a link in a record names no further request.
   */
  public advisories(
    url: string,
    name: string,
    signal?: AbortSignal,
  ): Promise<RepositoryAdvisories> {
    const request = apiUrl(url, `api/packages/${encodeURIComponent(name)}/advisories`);
    const key = `${url}\n${name}\n${this.authorizationFor(url, request) ? 'token' : 'none'}`;

    return this.cached(this.advisoryLists, key, name, signal, async () => {
      const response = await this.get(request, name, 'advisories', url);

      return parseRepositoryAdvisories(await body(response, name), name);
    });
  }

  /** pub.dev's points, likes, downloads and tags for one of its own packages. */
  public score(name: string, signal?: AbortSignal): Promise<PackageScore> {
    return this.cached(this.scores, name, name, signal, async () => {
      const response = await this.get(
        apiUrl(PUB_DEV, `api/packages/${encodeURIComponent(name)}/score`),
        name,
      );

      return parseScore(await body(response, name));
    });
  }

  /** pub.dev's most used package names, kept for 8 hours as its API page asks. */
  public completionNames(signal?: AbortSignal): Promise<readonly string[]> {
    if (!this.completion || this.now() - this.completion.at > COMPLETION_LIFETIME_MS) {
      const names = this.limiter
        .run(() => this.http(apiUrl(PUB_DEV, 'api/package-name-completion-data')))
        .then(async (response) => {
          if (response.status !== 200) {
            throw new Error(`pub.dev answered ${String(response.status)} for its package names.`);
          }

          return parseCompletionData(await body(response, 'the package names'));
        });
      const entry = { at: this.now(), names };

      // A failure is not kept, so the next search tries again.
      names.catch(() => {
        if (this.completion === entry) {
          this.completion = undefined;
        }
      });
      this.completion = entry;
    }

    return raceAbort(this.completion.names, signal);
  }

  /**
   * The tokens and trust of a fresh reading. When either differs from the last, every answer is
   * forgotten (a failure from before trust is not kept after it), and the result is true.
   */
  public useCredentials(access: CredentialAccess): boolean {
    const changed =
      this.access === undefined ||
      this.access.trusted !== access.trusted ||
      !this.access.credentials.sameAs(access.credentials);

    this.access = access;

    if (changed) {
      this.expire();
    }

    return changed;
  }

  /** What a repository at a normalised address said of the token sent to it, if it refused it. */
  public accessProblem(url: string): string | undefined {
    return this.accessProblems.get(url);
  }

  /** Refresh: every answer is forgotten, so the next lookup asks again. */
  public expire(): void {
    this.accessProblems.clear();
    this.advisoryLists.clear();
    this.listings.clear();
    this.scores.clear();
    this.completion = undefined;
    this.versionsKept = 0;
  }

  private cached<Value>(
    store: Map<string, Promise<Value>>,
    key: string,
    name: string,
    signal: AbortSignal | undefined,
    load: () => Promise<Value>,
  ): Promise<Value> {
    if (!isValidPackageName(name)) {
      return Promise.reject(new Error('That is not a valid package name.'));
    }

    let entry = store.get(key);

    if (!entry) {
      entry = load();
      entry.catch(() => {
        if (store.get(key) === entry) {
          store.delete(key);
        }
      });
      store.set(key, entry);
    }

    return raceAbort(entry, signal);
  }

  /** The header the token rule allows for a request to a repository, if any (trusted only). */
  private authorizationFor(repository: string, request: string): string | undefined {
    return this.access?.trusted === true
      ? this.access.credentials.tokenFor(repository)?.authorizationFor(request)
      : undefined;
  }

  /**
   * Why a repository was asked without a token it may need, or undefined when nothing was held
   * back: the workspace is not trusted (and it is not pub.dev), or the user's entry for it cannot
   * be sent. Then any answer but 200 is not "not found".
   */
  private withheld(repository: string | undefined): string | undefined {
    if (repository === undefined || this.access === undefined) {
      return undefined;
    }

    if (!this.access.trusted) {
      return isPubDev(repository)
        ? undefined
        : 'it was asked without a token, since tokens are read only once the workspace is trusted';
    }

    const unusable = this.access.credentials.tokenFor(repository)?.unusable;

    return unusable === undefined
      ? undefined
      : `it was asked without the token your pub-tokens.json has for it: ${unusable}`;
  }

  private async get(
    url: string,
    name: string,
    what: 'advisories' | 'listing' = 'listing',
    repository?: string,
  ): Promise<HttpResponse> {
    const authorization =
      repository === undefined ? undefined : this.authorizationFor(repository, url);
    const response = await this.limiter.run(() =>
      this.http(url, {
        headers: { accept: PUB_V2, ...(authorization ? { authorization } : {}) },
        // A token goes to the one address it was for: a redirect is handed back, not followed.
        ...(authorization ? { redirect: 'manual' as const } : {}),
      }),
    );
    const host = new URL(url).host;
    const withheld = this.withheld(repository);

    if (authorization && REDIRECTS.has(response.status)) {
      throw new Error(
        `${host} redirected the request for ${name}; a token is never sent on to another address, so the redirect was not followed.`,
      );
    }

    if (response.status !== 200 && withheld !== undefined) {
      throw new Error(
        `${host} answered ${String(response.status)} for ${name}, but ${withheld}, so that is not taken as "not found".`,
      );
    }

    if (response.status === 404) {
      // A repository that advertised advisories and has none to give is not "not found".
      throw what === 'advisories'
        ? new Error(`${host} has no advisories endpoint for ${name}.`)
        : new NotFoundError(name, host);
    }

    // A repository that needs a token is not "not found". Its challenge's text is its own to
    // write, and is never shown.
    if (response.status === 401 || response.status === 403) {
      if (authorization && repository !== undefined) {
        const problem = `It did not accept the token your pub-tokens.json has for it (${String(response.status)}).`;

        this.accessProblems.set(repository, problem);
        throw new Error(
          `${host} did not accept the token for ${name} (${String(response.status)}).`,
        );
      }

      throw new Error(
        `${host} asks for a token for ${name} (${String(response.status)}), and your pub-tokens.json has none for it.`,
      );
    }

    if (response.status !== 200) {
      throw new Error(`${host} answered ${String(response.status)} for ${name}.`);
    }

    if (authorization && repository !== undefined) {
      this.accessProblems.delete(repository);
    }

    return response;
  }
}

/** An address under a normalised repository address, which ends in `/` only when it has a path. */
function apiUrl(base: string, path: string): string {
  return `${base}${base.endsWith('/') ? '' : '/'}${path}`;
}

async function body(response: HttpResponse, name: string): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    // A body over the size limit says so; anything else is an answer that is not JSON.
    throw error instanceof RangeError
      ? error
      : new Error(`The answer for ${name} could not be read as JSON.`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function own(value: unknown, key: string): unknown {
  return isRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined;
}

function text(value: unknown, length = MAX_TEXT): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, length) : undefined;
}

/**
 * Reads a listing: `name`, `latest`, `versions` (each `version`, `pubspec`, `published` and, when
 * true, `retracted`), and `isDiscontinued`, `replacedBy` and `advisoriesUpdated` when they apply.
 * Everything in it is the repository's to write, so each value is checked for its type and cut to
 * a length; a version pub_semver would refuse is passed over; of a version's pubspec only
 * `environment` and `description` are read, and `archive_url` is never kept.
 */
export function parseListing(listing: unknown, name: string): Listing {
  const versions = own(listing, 'versions');

  if (!Array.isArray(versions)) {
    throw new Error(`The answer for ${name} is not a package listing.`);
  }

  const read: RepositoryVersion[] = [];
  const seen = new Set<string>();

  for (const entry of versions.slice(0, MAX_VERSIONS)) {
    const version = own(entry, 'version');

    if (typeof version !== 'string' || !isValidVersion(version) || seen.has(version)) {
      continue;
    }

    seen.add(version);
    const pubspec = own(entry, 'pubspec');
    const environment = own(pubspec, 'environment');
    const published = text(own(entry, 'published'), 64);
    const sdk = text(own(environment, 'sdk'), MAX_CONSTRAINT_TEXT);
    const flutter = text(own(environment, 'flutter'), MAX_CONSTRAINT_TEXT);
    const description = text(own(pubspec, 'description'));

    read.push({
      retracted: own(entry, 'retracted') === true,
      version,
      ...(description ? { description } : {}),
      ...(flutter ? { flutter } : {}),
      ...(published && !Number.isNaN(Date.parse(published)) ? { published } : {}),
      ...(sdk ? { sdk } : {}),
    });
  }

  read.sort((left, right) => compareVersionText(right.version, left.version));

  const latest = own(own(listing, 'latest'), 'version');
  // A listing is kept for every package asked about, so a description is kept only for the version
  // that speaks for the package (the latest, else the newest): the others take its description.
  const speaker = typeof latest === 'string' && seen.has(latest) ? latest : read[0]?.version;
  const replacedBy = own(listing, 'replacedBy');
  const advisoriesUpdated = text(own(listing, 'advisoriesUpdated'), 64);

  return {
    truncated: versions.length > MAX_VERSIONS,
    versions: read.map(({ description, ...rest }) =>
      description !== undefined && rest.version === speaker ? { ...rest, description } : rest,
    ),
    ...(advisoriesUpdated ? { advisoriesUpdated } : {}),
    ...(own(listing, 'isDiscontinued') === true
      ? {
          discontinued:
            typeof replacedBy === 'string' && isValidPackageName(replacedBy) ? { replacedBy } : {},
        }
      : {}),
    ...(typeof latest === 'string' && seen.has(latest) ? { latest } : {}),
  };
}

/**
 * `{"advisories": [...]}` of the repository specification: OSV records, each read with the Pub
 * reader under its own id. A record that cannot be read, or one beyond the first
 * `MAX_ADVISORIES`, makes the answer incomplete rather than being dropped.
 */
export function parseRepositoryAdvisories(value: unknown, name: string): RepositoryAdvisories {
  const records = own(value, 'advisories');

  if (!Array.isArray(records)) {
    throw new Error(`The advisories answer for ${name} could not be read.`);
  }

  const advisories: Advisory[] = [];
  let incomplete = records.length > MAX_ADVISORIES;

  for (const record of records.slice(0, MAX_ADVISORIES)) {
    const id = own(record, 'id');
    const advisory = isAdvisoryId(id) ? parseAdvisory(record, id) : undefined;

    if (advisory) {
      advisories.push(advisory);
    } else {
      incomplete = true;
    }
  }

  return { advisories, incomplete };
}

/** pub.dev's score: numbers that are numbers, and tags that are short text. */
export function parseScore(score: unknown): PackageScore {
  const number = (key: string): number | undefined => {
    const value = own(score, key);
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
  };
  const tags = own(score, 'tags');
  const downloads30Days = number('downloadCount30Days');
  const grantedPoints = number('grantedPoints');
  const likes = number('likeCount');
  const maxPoints = number('maxPoints');

  return {
    tags: Array.isArray(tags)
      ? tags
          .filter((tag): tag is string => typeof tag === 'string' && tag.length <= 100)
          .slice(0, MAX_TAGS)
      : [],
    ...(downloads30Days === undefined ? {} : { downloads30Days }),
    ...(grantedPoints === undefined ? {} : { grantedPoints }),
    ...(likes === undefined ? {} : { likes }),
    ...(maxPoints === undefined ? {} : { maxPoints }),
  };
}

/** `{"packages": [...]}`: the names, in pub.dev's order, that are valid package names. */
export function parseCompletionData(data: unknown): string[] {
  const packages = own(data, 'packages');

  if (!Array.isArray(packages)) {
    throw new Error('pub.dev’s package names could not be read.');
  }

  return packages
    .slice(0, MAX_COMPLETION_NAMES)
    .filter((name): name is string => typeof name === 'string' && isValidPackageName(name));
}

/**
 * Searches the names on this machine: those that start with the text first, then those that hold
 * it, each in pub.dev's order (most used first). Nothing typed is sent anywhere.
 */
export function searchNames(
  names: readonly string[],
  query: string,
  skip: number,
  take: number,
): { readonly hasMore: boolean; readonly names: readonly string[] } {
  const wanted = query.trim().toLowerCase();

  if (!wanted) {
    return { hasMore: false, names: [] };
  }

  const starts: string[] = [];
  const holds: string[] = [];

  for (const name of names) {
    const lower = name.toLowerCase();

    if (lower.startsWith(wanted)) {
      starts.push(name);
    } else if (lower.includes(wanted)) {
      holds.push(name);
    }
  }

  const all = [...starts, ...holds];

  return { hasMore: all.length > skip + take, names: all.slice(skip, skip + take) };
}
