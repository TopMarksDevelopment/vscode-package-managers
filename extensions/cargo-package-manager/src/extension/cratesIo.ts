import { ConcurrencyLimiter, raceAbort } from '../../../../src/family/extension/concurrency';
import type { HttpClient, HttpResponse } from '../../../../src/family/extension/http';
import type { CrateDependency, DependencyKind } from '../shared/model';
import { indexPath, isValidCrateName } from '../shared/names';
import { httpLinkOf } from '../../../../src/family/extension/links';
import { compareVersions, parseVersion } from './versions';

/**
 * crates.io's index and API. Its `config.json` names `https://crates.io` as the API, and the
 * captured copy is in the test fixtures; a registry of another's choosing reads its own `config.json`
 * when phase 4 asks one.
 */
const INDEX = 'https://index.crates.io';
const API = 'https://crates.io';

/** crates.io asks clients to keep concurrency modest. */
const MAX_PARALLEL_REQUESTS = 10;

/** What the index serves its files with; kept when an answer does not say. */
const DEFAULT_MAX_AGE_SECONDS = 600;

const NOT_FOUND = new Set([404, 410, 451]);

/** The index format versions read: Cargo itself skips a line with a newer `v`. */
const MAX_INDEX_FORMAT = 2;

export class NotFoundError extends Error {
  public constructor(name: string, where = 'on crates.io') {
    super(`${name} was not found ${where}.`);
    this.name = 'NotFoundError';
  }
}

/** One version, as a line of the sparse index describes it. */
export interface IndexVersion {
  readonly dependencies: readonly CrateDependency[];
  readonly features: readonly string[];
  readonly rustVersion?: string;
  readonly version: string;
  readonly yanked: boolean;
}

/** What the API says of a crate that the index does not: its description, links and licences. */
export interface CrateInfo {
  readonly description?: string;
  readonly documentation?: string;
  readonly homepage?: string;
  /** Each version's licence, by version. */
  readonly licenses: ReadonlyMap<string, string>;
  readonly repository?: string;
}

export interface SearchHit {
  readonly description?: string;
  readonly downloads?: number;
  readonly id: string;
  readonly latest?: string;
}

export interface SearchPage {
  readonly hits: readonly SearchHit[];
  readonly total: number;
}

interface IndexEntry {
  readonly etag?: string;
  /** When the copy stops being fresh, by `now`. */
  freshUntil: number;
  readonly versions: readonly IndexVersion[];
}

export interface CratesIoOptions {
  readonly api?: string;
  readonly index?: string;
  /**
   * Set for the index of a registry that is not crates.io: how it is named in a message, such as
   * "the registry `private`". Such a client sends no token, so a 401 or 403 says the registry wants
   * one rather than that the crate is missing.
   */
  readonly label?: string;
  /** What to say a registry that needs a token and has none should do, such as the variable to set. */
  readonly tokenHint?: string;
  /**
   * The token for a registry that is not crates.io, asked for when a file is, so a changed
   * environment is seen after Refresh. It is sent only to that registry's index files, and only when
   * the registry's `config.json` says `auth-required`; a redirect is never followed with it.
   */
  readonly token?: () => string | undefined;
  /**
   * Whether the registry is asked without the token it would have had, because the workspace is not
   * trusted. Its 401, 403 or "not found" may then be only what it tells a stranger, so none is taken
   * for an answer, and one that says it wants a token is not asked for a crate at all.
   */
  readonly withheld?: () => boolean;
  readonly now?: () => number;
}

/** A registry asked as a stranger before trust, whose answer is not taken for one. */
export class TrustRequiredError extends Error {
  public constructor(detail: string) {
    super(`${detail} Trust this folder to look it up.`);
    this.name = 'TrustRequiredError';
  }
}

/**
 * crates.io as phase 1 reads it: a crate's file from the sparse index, a crate's details and a
 * search from the API. Nothing is sent but the crate's name or the search text, and no credential.
 * A name is checked against crates.io's rule before it becomes part of a path or an address.
 *
 * A crate's file is kept for the `max-age` it was served with (600 seconds), then asked again with
 * its `ETag`, so an unchanged file costs a `304` and no body. `expire` (Refresh) makes every copy
 * stale, so the next lookup revalidates. API answers are kept until `expire`.
 */
export class CratesIo {
  private readonly api: string;
  private readonly details = new Map<string, Promise<CrateInfo>>();
  private readonly files = new Map<string, IndexEntry>();
  private readonly index: string;
  private readonly label: string | undefined;
  private authRequired: Promise<boolean | undefined> | undefined;
  private readonly token: (() => string | undefined) | undefined;
  private readonly tokenHint: string;
  private readonly withheld: () => boolean;
  private readonly limiter = new ConcurrencyLimiter(MAX_PARALLEL_REQUESTS);
  private readonly now: () => number;
  private readonly pending = new Map<string, Promise<readonly IndexVersion[]>>();

  public constructor(
    private readonly http: HttpClient,
    options: CratesIoOptions = {},
  ) {
    this.api = (options.api ?? API).replace(/\/+$/u, '');
    this.index = (options.index ?? INDEX).replace(/\/+$/u, '');
    this.label = options.label;
    this.token = options.token;
    this.tokenHint = options.tokenHint ?? '';
    this.withheld = options.withheld ?? (() => false);
    this.now = options.now ?? Date.now;
  }

  /** Every version the index lists for a crate, in the order it lists them (oldest first). */
  public versions(name: string, signal?: AbortSignal): Promise<readonly IndexVersion[]> {
    if (!isValidCrateName(name)) {
      return Promise.reject(invalidName(name));
    }

    const key = name.toLowerCase();
    const cached = this.files.get(key);

    if (cached && this.now() < cached.freshUntil) {
      return Promise.resolve(cached.versions);
    }

    let entry = this.pending.get(key);

    if (!entry) {
      entry = this.fetchIndex(name, cached).finally(() => this.pending.delete(key));
      this.pending.set(key, entry);
    }

    return raceAbort(entry, signal);
  }

  public crate(name: string, signal?: AbortSignal): Promise<CrateInfo> {
    if (!isValidCrateName(name)) {
      return Promise.reject(invalidName(name));
    }

    const key = name.toLowerCase();
    let entry = this.details.get(key);

    if (!entry) {
      entry = this.get(`${this.api}/api/v1/crates/${encodeURIComponent(name)}`, name).then(
        async (response) => parseCrateInfo(await response.json()),
      );
      // A failure is not kept, so the next request tries again.
      entry.catch(() => this.details.delete(key));
      this.details.set(key, entry);
    }

    return raceAbort(entry, signal);
  }

  public async search(
    query: string,
    skip: number,
    size: number,
    signal?: AbortSignal,
  ): Promise<SearchPage> {
    const page = Math.floor(skip / size) + 1;
    const url = `${this.api}/api/v1/crates?q=${encodeURIComponent(query)}&per_page=${String(size)}&page=${String(page)}`;
    const response = await this.get(url, 'The search', signal);

    return parseSearch(await response.json());
  }

  /** Refresh: every copy is stale, so the next lookup asks again and an unchanged file costs a 304. */
  public expire(): void {
    for (const entry of this.files.values()) {
      entry.freshUntil = Number.NEGATIVE_INFINITY;
    }

    this.details.clear();
    this.authRequired = undefined;
  }

  private async fetchIndex(
    name: string,
    cached: IndexEntry | undefined,
  ): Promise<readonly IndexVersion[]> {
    const withheld = this.label !== undefined && this.withheld();
    const token = this.label && !withheld ? await this.tokenToSend() : undefined;

    if (withheld) {
      await this.refuseWhenTokenNeeded();
    }

    const response = await this.get(
      `${this.index}/${indexPath(name)}`,
      name,
      undefined,
      {
        ...(cached?.etag ? { 'if-none-match': cached.etag } : {}),
        ...(token === undefined ? {} : { authorization: token }),
      },
      token !== undefined,
      withheld,
    );
    const freshUntil = this.now() + maxAgeSeconds(response.cacheControl) * 1000;

    if (response.status === 304 && cached) {
      cached.freshUntil = freshUntil;
      return cached.versions;
    }

    if (!response.text) {
      throw new Error(`The answer for ${name} could not be read.`);
    }

    const versions = parseIndexFile(await response.text(), name);

    this.files.set(name.toLowerCase(), {
      freshUntil,
      versions,
      ...(response.etag ? { etag: response.etag } : {}),
    });

    return versions;
  }

  /**
   * The token to send with an index file, or undefined for none. A registry is asked whether it needs
   * one before any is sent, so a token is never offered where it was not asked for; one that does
   * and has none set fails here, with how to set it, rather than with a bare 401.
   */
  private async tokenToSend(): Promise<string | undefined> {
    if (!(await this.needsToken())) {
      return undefined;
    }

    const token = this.token?.();

    if (token === undefined) {
      throw new Error(
        `${hostOf(this.index)} needs a token (its index says auth-required), and none is set for it. ${this.tokenHint}`.trim(),
      );
    }

    return token;
  }

  /** Before trust: a registry that says it wants a token is not sent a crate's name for nothing. */
  private async refuseWhenTokenNeeded(): Promise<void> {
    if ((await this.authRequirement()) === true) {
      throw new TrustRequiredError(
        `${hostOf(this.index)} needs the token your own Cargo configuration gives it (its index says auth-required), which is not sent until the workspace is trusted.`,
      );
    }
  }

  private async needsToken(): Promise<boolean> {
    return (await this.authRequirement()) === true;
  }

  /**
   * The registry's own `config.json`, asked without a token and kept until Refresh: whether it says
   * `auth-required`, or undefined when it could not be read (which a registry may do to a stranger).
   */
  private authRequirement(): Promise<boolean | undefined> {
    this.authRequired ??= this.http(`${this.index}/config.json`)
      .then(async (response) => {
        const body = response.status === 200 ? await response.json() : undefined;

        if (typeof body !== 'object' || body === null) {
          return undefined;
        }

        return 'auth-required' in body
          ? (body as { 'auth-required'?: unknown })['auth-required'] === true
          : false;
      })
      .catch(() => undefined);

    return this.authRequired;
  }

  private async get(
    url: string,
    what: string,
    signal?: AbortSignal,
    headers?: Readonly<Record<string, string>>,
    withToken = false,
    withheld = false,
  ): Promise<HttpResponse> {
    const response = await this.limiter.run(() =>
      this.http(url, {
        signal,
        ...(headers ? { headers } : {}),
        // A token goes to the one address it was for: a redirect is handed back, not followed.
        ...(withToken ? { redirect: 'manual' as const } : {}),
      }),
    );

    if (withToken && response.status >= 300 && response.status < 400) {
      throw new Error(
        `${hostOf(url)} redirected the request for ${what}; the token is not sent to another address, so it was not followed.`,
      );
    }

    if (
      withheld &&
      (NOT_FOUND.has(response.status) || response.status === 401 || response.status === 403) &&
      (await this.authRequirement()) !== false
    ) {
      throw new TrustRequiredError(
        `${hostOf(url)} answered ${String(response.status)} to a request without the token your own Cargo configuration gives it, which may only mean it hides what it holds from a stranger.`,
      );
    }

    // What Cargo reads as "no such crate" from a sparse index.
    if (NOT_FOUND.has(response.status)) {
      throw new NotFoundError(what, this.label ? `in ${this.label}` : undefined);
    }

    if (response.status !== 200 && response.status !== 304) {
      const refused =
        this.label !== undefined && (response.status === 401 || response.status === 403);
      const said = !refused
        ? ''
        : withToken
          ? ': the token that was sent was not accepted'
          : ': it needs a token, which this version does not send';

      throw new Error(`${hostOf(url)} answered ${String(response.status)} for ${what}${said}.`);
    }

    return response;
  }
}

function invalidName(name: string): Error {
  return new Error(`${name.slice(0, 64)} is not a valid crate name.`);
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'crates.io';
  }
}

function maxAgeSeconds(cacheControl: string | undefined): number {
  const match = /(?:^|[,\s])max-age=(\d{1,7})(?:$|[,\s])/u.exec(cacheControl ?? '');
  return match ? Number(match[1]) : DEFAULT_MAX_AGE_SECONDS;
}

const KINDS: Readonly<Record<string, DependencyKind>> = {
  build: 'build',
  dev: 'development',
  normal: 'runtime',
};

/**
 * A crate's file: one JSON object per line, each a version. A line that cannot be read, is about
 * another crate, has a version that cannot be ordered, or has a format newer than this reads is
 * skipped, as Cargo skips it. A key is only ever read as an own property of what `JSON.parse` made.
 */
export function parseIndexFile(text: string, name: string): IndexVersion[] {
  const versions: IndexVersion[] = [];
  const wanted = name.toLowerCase();

  for (const line of text.split('\n')) {
    let entry: unknown;

    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    if (!isRecord(entry) || typeof entry.name !== 'string' || entry.name.toLowerCase() !== wanted) {
      continue;
    }

    const format = Object.hasOwn(entry, 'v') ? entry.v : 1;

    if (
      typeof entry.vers !== 'string' ||
      !parseVersion(entry.vers) ||
      typeof format !== 'number' ||
      format > MAX_INDEX_FORMAT
    ) {
      continue;
    }

    versions.push({
      dependencies: (Array.isArray(entry.deps) ? entry.deps : []).flatMap(readIndexDependency),
      features: [...new Set([...ownKeys(entry.features), ...ownKeys(entry.features2)])].sort(),
      version: entry.vers,
      yanked: entry.yanked === true,
      ...(typeof entry.rust_version === 'string' ? { rustVersion: entry.rust_version } : {}),
    });
  }

  return versions;
}

function readIndexDependency(value: unknown): CrateDependency[] {
  if (!isRecord(value) || typeof value.name !== 'string' || typeof value.req !== 'string') {
    return [];
  }

  const kind =
    typeof value.kind === 'string' && Object.hasOwn(KINDS, value.kind)
      ? KINDS[value.kind]
      : 'runtime';

  return [
    {
      kind: kind ?? 'runtime',
      // A renamed dependency's `name` is the key the crate uses, and `package` the crate itself.
      name: typeof value.package === 'string' ? value.package : value.name,
      optional: value.optional === true,
      requirement: value.req,
      ...(typeof value.target === 'string' ? { target: value.target } : {}),
    },
  ];
}

function parseCrateInfo(body: unknown): CrateInfo {
  const crate = isRecord(body) && isRecord(body.crate) ? body.crate : {};
  const licenses = new Map<string, string>();

  for (const version of isRecord(body) && Array.isArray(body.versions) ? body.versions : []) {
    if (
      isRecord(version) &&
      typeof version.num === 'string' &&
      parseVersion(version.num) &&
      typeof version.license === 'string'
    ) {
      licenses.set(version.num, version.license);
    }
  }

  const description = textOf(crate.description);
  const documentation = httpLinkOf(crate.documentation);
  const homepage = httpLinkOf(crate.homepage);
  const repository = httpLinkOf(crate.repository);

  return {
    licenses,
    ...(description ? { description } : {}),
    ...(documentation ? { documentation } : {}),
    ...(homepage ? { homepage } : {}),
    ...(repository ? { repository } : {}),
  };
}

function parseSearch(body: unknown): SearchPage {
  if (!isRecord(body) || !Array.isArray(body.crates)) {
    throw new Error('The search answer could not be read.');
  }

  const meta = isRecord(body.meta) ? body.meta : {};

  return {
    hits: body.crates.flatMap((crate): SearchHit[] => {
      if (!isRecord(crate) || typeof crate.name !== 'string' || !isValidCrateName(crate.name)) {
        return [];
      }

      const description = textOf(crate.description);
      const latest = [crate.max_stable_version, crate.max_version].find(
        (version): version is string =>
          typeof version === 'string' && parseVersion(version) !== undefined,
      );

      return [
        {
          id: crate.name,
          ...(description ? { description } : {}),
          ...(typeof crate.downloads === 'number' && Number.isFinite(crate.downloads)
            ? { downloads: crate.downloads }
            : {}),
          ...(latest ? { latest } : {}),
        },
      ];
    }),
    total: typeof meta.total === 'number' && Number.isFinite(meta.total) ? meta.total : 0,
  };
}

/** Versions newest first, the order a picker shows them in. */
export function newestFirst(versions: readonly IndexVersion[]): IndexVersion[] {
  return [...versions].sort((left, right) => compareVersions(right.version, left.version));
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function ownKeys(value: unknown): string[] {
  return isRecord(value) ? Object.keys(value) : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
