import {
  ConcurrencyLimiter,
  isAbortError,
  raceAbort,
} from '../../../../src/family/extension/concurrency';
import type { HttpClient, HttpResponse } from '../../../../src/family/extension/http';
import { farther } from '../../../../src/family/extension/localHosts';
import type { AddressPlace } from '../../../../src/family/extension/localHosts';
import { AddressRefusedError, describePlace } from '../../../../src/family/extension/transport';
import { isValidPackageName } from '../shared/names';
import type { Credentials } from './credentials';
import { parseReleases } from './packagist';
import type { PackageRelease } from './packagist';
import { usableAddress } from './repositories';

/**
 * An answer, the address that gave it (a redirect can make it another than the one asked), and
 * whether any hop on the way was asked without the credential the user holds for its host.
 */
interface Answer {
  /** Where the chain that got this answer is bound to (`farther`), for an address its body names. */
  readonly place: AddressPlace | undefined;
  readonly response: HttpResponse;
  readonly url: string;
  readonly withheld: boolean;
}

/** Private repositories get the same courtesy as Packagist: a handful of requests at once. */
const MAX_PARALLEL_REQUESTS = 10;
const MAX_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * A repository could not answer. The message is shown to the user and logged, so it never holds the
 * repository's address or anything from a credential: the caller says which repository.
 */
export class RepositoryError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'RepositoryError';
  }
}

/** The repository does not serve Composer's v2 metadata, which is the only kind this reads. */
export class UnsupportedRepositoryError extends RepositoryError {
  public constructor() {
    super(
      "does not serve Composer's v2 metadata (its packages.json has no metadata-url), which is the only kind this manager reads",
    );
    this.name = 'UnsupportedRepositoryError';
  }
}

/**
 * The repository was asked without the credential the user's own configuration holds for its host,
 * because the workspace is not trusted, and gave no release of the package: any status, an empty
 * list, or a root this manager cannot read. A private repository can show a stranger a 404, an empty
 * list or another root altogether, so none of that is "not found", and the name is not handed on to a
 * later repository or to Packagist, where anyone could have registered it.
 */
export class CredentialWithheldError extends RepositoryError {
  /** `answer` says what came back, as a phrase that follows the repository's name. */
  public constructor(answer: string) {
    super(
      `${answer} to a request without the credential set for its host, which is not sent until this workspace is trusted, so no other repository is asked for it. Trust this workspace to look it up. A package that repository does not hold goes to Packagist before trust only when its \`only\` or \`exclude\` in your global configuration leaves the package out`,
    );
    this.name = 'CredentialWithheldError';
  }
}

/** A root's template, and whether it was asked without the credential the user holds for it. */
interface Root {
  /**
   * Where the root's chain was bound to: the metadata address it names is a new request, but never
   * one nearer than the repository that named it.
   */
  readonly place: AddressPlace | undefined;
  readonly template: string;
  readonly withheld: boolean;
}

/**
 * One `composer` repository at a base address, read through the v2 protocol: `packages.json` names a
 * `metadata-url`, and each package is one request to it. Every request goes through `get`, which
 * decides the credential for each address it is about to ask and follows a redirect only after
 * deciding again, so a credential reaches the host it names and no other, however a server redirects.
 */
class ComposerRepository {
  private readonly limiter = new ConcurrencyLimiter(MAX_PARALLEL_REQUESTS);
  private metadata: Promise<Root> | undefined;
  private readonly releases = new Map<string, Promise<readonly PackageRelease[] | undefined>>();

  public constructor(
    private readonly http: HttpClient,
    private readonly baseUrl: string,
    private readonly credentials: Credentials,
  ) {}

  public lookUp(
    name: string,
    signal?: AbortSignal,
  ): Promise<readonly PackageRelease[] | undefined> {
    if (!isValidPackageName(name)) {
      return Promise.reject(
        new RepositoryError(`was asked for ${name}, which is not a package name`),
      );
    }

    let entry = this.releases.get(name);

    if (!entry) {
      entry = this.metadataTemplate(signal).then((root) =>
        this.fetchReleases(root.template.replace('%package%', name), name, root, signal),
      );
      // A failure is not kept, so the next request tries again.
      entry.catch(() => this.releases.delete(name));
      this.releases.set(name, entry);
    }

    return raceAbort(entry, signal);
  }

  private metadataTemplate(signal: AbortSignal | undefined): Promise<Root> {
    this.metadata ??= this.readRoot(signal);
    this.metadata.catch(() => {
      this.metadata = undefined;
    });

    return this.metadata;
  }

  private async readRoot(signal: AbortSignal | undefined): Promise<Root> {
    const root = rootAddress(this.baseUrl);
    const answer = await this.get(root, signal);

    return this.believed(
      answer.withheld,
      'served no packages.json this manager can read',
      async () => {
        this.expectOk(answer);
        const body = asRecord(await readJson(answer.response));
        const template = body['metadata-url'];

        if (typeof template !== 'string' || !template.includes('%package%')) {
          throw new UnsupportedRepositoryError();
        }

        return {
          place: answer.place,
          template: resolveTemplate(template, root),
          withheld: answer.withheld,
        };
      },
    );
  }

  /**
   * The releases, or undefined when the repository does not have the package. When the root or this
   * answer was asked without the credential the user holds, nothing short of a release is believed.
   */
  private async fetchReleases(
    url: string,
    name: string,
    root: Root,
    signal: AbortSignal | undefined,
  ): Promise<readonly PackageRelease[] | undefined> {
    const answer = await this.get(url, signal, root.place);
    const withheld = root.withheld || answer.withheld;
    const { response } = answer;

    if (response.status === 404 && !withheld) {
      return undefined;
    }

    const releases = await this.believed(
      withheld,
      'answered with something that is not JSON',
      async () => {
        this.expectOk({ ...answer, withheld });
        return parseReleases(await readJson(response), name);
      },
    );

    if (releases.length > 0) {
      return releases;
    }

    if (withheld) {
      throw new CredentialWithheldError('listed no release of it');
    }

    return undefined;
  }

  /**
   * Runs `read`; when the answer was asked without the credential, a failure to read it becomes a
   * `CredentialWithheldError` (saying `answer`), so it is neither "not found" nor handed on.
   */
  private async believed<T>(withheld: boolean, answer: string, read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      if (
        !withheld ||
        error instanceof CredentialWithheldError ||
        !(error instanceof RepositoryError)
      ) {
        throw error;
      }

      throw new CredentialWithheldError(answer);
    }
  }

  private expectOk({ response, url, withheld }: Answer): void {
    if (response.status >= 200 && response.status < 300) {
      return;
    }

    if (withheld) {
      throw new CredentialWithheldError(`answered HTTP ${String(response.status)}`);
    }

    if (response.status === 401 || response.status === 403) {
      throw new RepositoryError(
        this.credentials.has(url)
          ? `refused the credential set for its host (HTTP ${String(response.status)})`
          : `needs a credential and none is set for its host in auth.json or COMPOSER_AUTH (HTTP ${String(response.status)})`,
      );
    }

    throw new RepositoryError(`answered HTTP ${String(response.status)}`);
  }

  /** A GET, followed by hand, never nearer than `within` or any address before it in the chain. */
  private async get(
    start: string,
    signal: AbortSignal | undefined,
    within?: AddressPlace,
  ): Promise<Answer> {
    let url = start;
    let withheld = false;
    let firstPlace = within;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const target = usableAddress(url);

      if (!target.ok) {
        throw new RepositoryError(
          'pointed to an address that is not https, or http to this machine',
        );
      }

      const authorization = this.credentials.authorization(url);
      withheld ||= this.credentials.withholds(url);
      const response = await this.send(url, authorization, signal, firstPlace, hop === 0);
      firstPlace = farther(firstPlace, response.place);

      if (REDIRECTS.has(response.status) && response.location) {
        url = new URL(response.location, url).href;
        continue;
      }

      return { place: firstPlace, response, url, withheld };
    }

    throw new RepositoryError('redirected more than it will follow');
  }

  private async send(
    url: string,
    authorization: string | undefined,
    signal: AbortSignal | undefined,
    firstPlace: AddressPlace | undefined,
    named: boolean,
  ): Promise<HttpResponse> {
    try {
      return await this.limiter.run(() =>
        raceAbort(
          this.http(url, {
            // Never nearer than the first address of the chain.
            firstPlace,
            headers: { accept: 'application/json', ...(authorization ? { authorization } : {}) },
            redirect: 'manual',
            signal,
          }),
          signal,
        ),
      );
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }

      if (error instanceof AddressRefusedError) {
        throw new RepositoryError(
          named
            ? `named an address for its packages on ${describePlace(error.place)}, which it was not sent to, so it was not asked`
            : `redirected to ${describePlace(error.place)}, which it was not sent to, so it was not followed`,
        );
      }

      throw new RepositoryError(`could not be reached (${failureCode(error)})`);
    }
  }
}

/**
 * The repositories asked so far, one client for each address and credential, so a package is asked
 * of a repository once however many projects declare it. A fresh set starts when responses are to
 * be forgotten.
 */
export class RepositoryClients {
  private readonly clients = new Map<string, ComposerRepository>();

  public constructor(private readonly http: HttpClient) {}

  /** The package's releases, or undefined when the repository does not have it. */
  public lookUp(
    url: string,
    credentials: Credentials,
    name: string,
    signal?: AbortSignal,
  ): Promise<readonly PackageRelease[] | undefined> {
    const key = `${url}\n${credentials.fingerprint(url)}`;
    let client = this.clients.get(key);

    if (!client) {
      client = new ComposerRepository(this.http, url, credentials);
      this.clients.set(key, client);
    }

    return client.lookUp(name, signal);
  }
}

/** `packages.json` is the base address's, unless the address already names the file. */
function rootAddress(base: string): string {
  const url = new URL(base);

  if (!url.pathname.includes('/packages.json')) {
    url.pathname = `${url.pathname.replace(/\/+$/u, '')}/packages.json`;
  }

  return url.href;
}

/** `metadata-url` is a full address, a path on the repository's host, or relative to its folder. */
function resolveTemplate(template: string, root: string): string {
  if (/^https?:\/\//iu.test(template)) {
    return template;
  }

  const rootUrl = new URL(root);

  return template.startsWith('/')
    ? `${rootUrl.origin}${template}`
    : `${rootUrl.href.replace(/\/[^/]*$/u, '')}/${template}`;
}

async function readJson(response: HttpResponse): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new RepositoryError('answered with something that is not JSON');
  }
}

/** A network error's code (`ECONNREFUSED`), which says what happened without naming an address. */
function failureCode(error: unknown): string {
  const code = (value: unknown): string | undefined =>
    typeof value === 'object' && value !== null && 'code' in value && typeof value.code === 'string'
      ? value.code
      : undefined;

  return code(error) ?? code((error as { cause?: unknown } | undefined)?.cause) ?? 'network error';
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
