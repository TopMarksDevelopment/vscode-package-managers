import { ConcurrencyLimiter, raceAbort } from '../../../../src/family/extension/concurrency';
import type { HttpClient, HttpResponse } from '../../../../src/family/extension/http';
import { farther, isSecureOrLocal } from '../../../../src/family/extension/localHosts';
import type { AddressPlace } from '../../../../src/family/extension/localHosts';
import { AddressRefusedError, describePlace } from '../../../../src/family/extension/transport';
import { hostOfAddress } from '../../../../src/family/extension/sourcePlace';
import type { PackageVulnerability, VulnerabilitySeverity } from '../shared/model';
import { RegistryConfig } from './npmrc';
import type { RegistryVersion } from './versions';
import { isAffected } from './versions';

const MAX_PARALLEL_REQUESTS = 8;
const ABBREVIATED = 'application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8';

export interface Packument {
  readonly distTags: Readonly<Record<string, string>>;
  readonly versions: readonly RegistryVersion[];
}

export interface VersionManifest {
  readonly dependencies: readonly { readonly name: string; readonly range: string }[];
  readonly deprecated?: string;
  readonly description?: string;
  readonly homepage?: string;
  readonly keywords: readonly string[];
  readonly license?: string;
  readonly maintainers: readonly string[];
  readonly version: string;
}

export interface SearchHit {
  readonly date?: string;
  readonly description?: string;
  readonly id: string;
  readonly publisher?: string;
  readonly version: string;
}

export interface SearchPage {
  readonly hits: readonly SearchHit[];
  readonly total: number;
}

/** A lookup that found nothing, distinct from one that failed, so the UI can say which. */
export class NotFoundError extends Error {
  public constructor(what: string) {
    super(`${what} was not found in the registry.`);
    this.name = 'NotFoundError';
  }
}

/**
 * A registry asked without the credential the user's `.npmrc` holds for it, because the workspace
 * is not trusted, refused or said it has no such package. A private registry may answer a stranger
 * 404 to hide what it holds, so that is not an answer, and the name is asked of no other registry.
 */
export class TrustRequiredError extends Error {
  public constructor(url: string) {
    super(
      `${new URL(url).host} was asked without the credential in your .npmrc, which is not sent until the workspace is trusted. Trust this folder to look it up.`,
    );
    this.name = 'TrustRequiredError';
  }
}

/**
 * npm registries as configured: the public one unless a `.npmrc` names others, with each package
 * routed to the registry its scope selects and signed in with the credential for that host.
 * Responses are cached for the life of the object, so a refresh that should see new data creates a
 * fresh one. Search always uses the default registry, as `npm search` does.
 */
export class NpmRegistry {
  private readonly config: RegistryConfig;
  private readonly limiter = new ConcurrencyLimiter(MAX_PARALLEL_REQUESTS);
  private readonly packuments = new Map<string, Promise<Packument>>();
  private readonly manifests = new Map<string, Promise<VersionManifest>>();

  public constructor(
    private readonly http: HttpClient,
    source: RegistryConfig | string = RegistryConfig.DEFAULT,
  ) {
    this.config = typeof source === 'string' ? RegistryConfig.forRegistry(source) : source;
  }

  public get baseUrl(): string {
    return this.config.defaultRegistry;
  }

  /** The registry a package is fetched from. Group by this before auditing. */
  public registryFor(name: string): string {
    return this.config.registryFor(name);
  }

  public packument(name: string, signal?: AbortSignal): Promise<Packument> {
    return raceAbort(
      cached(this.packuments, name, () =>
        this.get(`${this.registryFor(name)}/${encodePackageName(name)}`, name, ABBREVIATED).then(
          parsePackument,
        ),
      ),
      signal,
    );
  }

  /** The newest version's manifest: small, and the only way to get a description cheaply. */
  public latestManifest(name: string, signal?: AbortSignal): Promise<VersionManifest> {
    return this.manifest(name, 'latest', signal);
  }

  public manifest(name: string, version: string, signal?: AbortSignal): Promise<VersionManifest> {
    return raceAbort(
      cached(this.manifests, `${name}@${version}`, () =>
        this.get(
          `${this.registryFor(name)}/${encodePackageName(name)}/${encodeURIComponent(version)}`,
          `${name}@${version}`,
        ).then(parseManifest),
      ),
      signal,
    );
  }

  public async search(
    query: string,
    from: number,
    size: number,
    signal?: AbortSignal,
  ): Promise<SearchPage> {
    const url = `${this.baseUrl}/-/v1/search?text=${encodeURIComponent(query)}&size=${String(size)}&from=${String(from)}`;
    return parseSearch(await this.get(url, 'The search', undefined, signal));
  }

  /**
   * Known advisories for exact versions, keyed by name then version. The registry filters by
   * version, but each advisory's range is checked again so a loose answer is never reported. Every
   * name must come from the same registry (see `registryFor`), which is the one asked.
   */
  public async audit(
    versionsByName: ReadonlyMap<string, readonly string[]>,
    signal?: AbortSignal,
  ): Promise<Map<string, Map<string, PackageVulnerability[]>>> {
    const result = new Map<string, Map<string, PackageVulnerability[]>>();

    if (versionsByName.size === 0) {
      return result;
    }

    const registries = new Set([...versionsByName.keys()].map((name) => this.registryFor(name)));
    const registry = registries.values().next().value as string;

    if (registries.size > 1) {
      throw new Error('Advisories must be requested from one registry at a time.');
    }

    const request = Object.fromEntries(versionsByName);
    const url = `${registry}/-/npm/v1/security/advisories/bulk`;
    const authorization = this.config.authorizationFor(url);
    const response = await this.limiter.run(() =>
      raceAbort(
        this.http(url, {
          body: JSON.stringify(request),
          headers: {
            'content-type': 'application/json',
            ...(authorization ? { authorization } : {}),
          },
          method: 'POST',
          // Never followed: a redirect would post the names and installed versions again,
          // wherever it pointed.
          redirect: 'manual',
          signal,
        }),
        signal,
      ),
    );

    this.refuseWithheldAnswer(url, response.status);

    if (response.status !== 200) {
      throw new Error(
        `${new URL(registry).host} advisory service answered ${String(response.status)}${describeAuthFailure(response.status)}`,
      );
    }

    const body = (await response.json()) as Record<string, unknown>;

    for (const [name, versions] of versionsByName) {
      const advisories = Array.isArray(body[name]) ? (body[name] as Record<string, unknown>[]) : [];
      const byVersion = new Map<string, PackageVulnerability[]>();

      for (const version of versions) {
        const affecting = advisories
          .filter(
            (advisory) =>
              typeof advisory.vulnerable_versions !== 'string' ||
              isAffected(version, advisory.vulnerable_versions),
          )
          .map(toVulnerability);

        if (affecting.length > 0) {
          byVersion.set(version, affecting);
        }
      }

      result.set(name, byVersion);
    }

    return result;
  }

  private async get(
    url: string,
    what: string,
    accept?: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const { response, url: answered } = await this.send(url, accept, signal);

    this.refuseWithheldAnswer(url, response.status);

    if (response.status === 404) {
      throw new NotFoundError(what);
    }

    if (response.status !== 200) {
      throw new Error(
        `${new URL(answered).host} answered ${String(response.status)} for ${what}${describeAuthFailure(response.status)}`,
      );
    }

    return response.json();
  }

  /**
   * A GET, with a redirect followed by hand whenever a credential is attached: the credential is
   * decided again for each address (`authorizationFor`), so a token never goes to another origin or
   * to a path outside the `//host/path/` entry it is written for, and that does not rest on which
   * `fetch` the editor gives the extension. A request that starts with no credential is left to the
   * shared client. A hop is never let nearer than the first address, as the shared client judges
   * for one it follows itself.
   */
  private async send(
    url: string,
    accept: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<{ readonly response: HttpResponse; readonly url: string }> {
    let current = url;
    let firstPlace: AddressPlace | undefined;

    for (let hop = 0; ; hop++) {
      const authorization = this.config.authorizationFor(current);
      const byHand = hop > 0 || authorization !== undefined;
      const headers = {
        ...(accept ? { accept } : {}),
        ...(authorization ? { authorization } : {}),
      };
      const address = current;
      const from = firstPlace;
      const response = await this.limiter
        .run(() =>
          raceAbort(
            this.http(address, {
              firstPlace: from,
              headers,
              signal,
              ...(byHand ? { redirect: 'manual' } : {}),
            }),
            signal,
          ),
        )
        .catch((error: unknown) => {
          throw error instanceof AddressRefusedError
            ? new Error(
                `${new URL(url).host} redirected the request to ${describePlace(error.place)}, which it was not sent to, so it was not followed.`,
              )
            : error;
        });
      firstPlace = farther(firstPlace, response.place);

      if (!byHand || !REDIRECTS.has(response.status)) {
        return { response, url: current };
      }

      const host = new URL(current).host;

      if (hop === MAX_REDIRECTS) {
        throw new Error(`${host} redirected the request more than ${String(MAX_REDIRECTS)} times.`);
      }

      const next = nextAddress(current, response.location);

      if (!next) {
        throw new Error(
          `${host} answered with a redirect that is not followed: only https, or plain http to this machine, is.`,
        );
      }

      current = next;
    }
  }

  private refuseWithheldAnswer(url: string, status: number): void {
    if (
      (status === 401 || status === 403 || status === 404) &&
      this.config.withholdsCredentialFor(url)
    ) {
      throw new TrustRequiredError(url);
    }
  }
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

/** Where a redirect leads, if it is somewhere a lookup may go: https, or plain http to this machine. */
function nextAddress(from: string, location: string | undefined): string | undefined {
  if (location === undefined) {
    return undefined;
  }

  try {
    const next = new URL(location, from);
    return isSecureOrLocal(next) && !next.username && !next.password ? next.href : undefined;
  } catch {
    return undefined;
  }
}

function describeAuthFailure(status: number): string {
  return status === 401 || status === 403
    ? '. Check the token for this registry in your .npmrc.'
    : '.';
}

/** Scoped names keep their `@` and encode only the slash, as the registry expects. */
export function encodePackageName(name: string): string {
  return name.startsWith('@') ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name);
}

function cached<T>(
  cache: Map<string, Promise<T>>,
  key: string,
  load: () => Promise<T>,
): Promise<T> {
  let entry = cache.get(key);

  if (!entry) {
    entry = load();
    cache.set(key, entry);
    // A failure must not stay cached: the next refresh should be able to try again.
    entry.catch(() => cache.delete(key));
  }

  return entry;
}

function parsePackument(body: unknown): Packument {
  const record = asRecord(body);
  const versions = asRecord(record.versions);
  const distTags = asRecord(record['dist-tags']);

  return {
    distTags: Object.fromEntries(
      Object.entries(distTags).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    ),
    versions: Object.entries(versions).map(([version, manifest]) => ({
      deprecated: Boolean(asRecord(manifest).deprecated),
      version,
    })),
  };
}

function parseManifest(body: unknown): VersionManifest {
  const record = asRecord(body);
  const license = record.license;
  const dependencies = Object.entries(asRecord(record.dependencies)).flatMap(([name, range]) =>
    typeof range === 'string' ? [{ name, range }] : [],
  );
  const maintainers = (Array.isArray(record.maintainers) ? record.maintainers : []).flatMap(
    (maintainer: unknown) => {
      const name = asRecord(maintainer).name;
      return typeof name === 'string' ? [name] : [];
    },
  );

  return {
    dependencies,
    keywords: Array.isArray(record.keywords)
      ? record.keywords.filter((keyword): keyword is string => typeof keyword === 'string')
      : [],
    maintainers,
    version: typeof record.version === 'string' ? record.version : '',
    ...(typeof record.deprecated === 'string' && record.deprecated
      ? { deprecated: record.deprecated }
      : {}),
    ...(typeof record.description === 'string' ? { description: record.description } : {}),
    ...(typeof record.homepage === 'string' ? { homepage: record.homepage } : {}),
    ...(typeof license === 'string' ? { license } : {}),
  };
}

function parseSearch(body: unknown): SearchPage {
  const record = asRecord(body);
  const objects = Array.isArray(record.objects) ? (record.objects as unknown[]) : [];
  const hits = objects.flatMap((entry): SearchHit[] => {
    const info = asRecord(asRecord(entry).package);
    const publisher = asRecord(info.publisher).username;

    return typeof info.name === 'string' && typeof info.version === 'string'
      ? [
          {
            id: info.name,
            version: info.version,
            ...(typeof info.date === 'string' ? { date: info.date } : {}),
            ...(typeof info.description === 'string' ? { description: info.description } : {}),
            ...(typeof publisher === 'string' ? { publisher } : {}),
          },
        ]
      : [];
  });

  return { hits, total: typeof record.total === 'number' ? record.total : hits.length };
}

const SEVERITIES = new Set<VulnerabilitySeverity>(['critical', 'high', 'low', 'moderate']);

function toVulnerability(advisory: Record<string, unknown>): PackageVulnerability {
  const severity = SEVERITIES.has(advisory.severity as VulnerabilitySeverity)
    ? (advisory.severity as VulnerabilitySeverity)
    : 'unknown';

  return {
    severity,
    ...(typeof advisory.url === 'string' ? { advisoryUrl: advisory.url } : {}),
    ...(typeof advisory.title === 'string' ? { title: advisory.title } : {}),
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Said of a package no registry knows: the host asked, not the address, which a path can fill with a token. */
export function notFoundMessage(registry: string): string {
  return `Not found in ${hostOfAddress(registry) ?? 'the registry'}. It may be private or come from another registry.`;
}
