import { isSecureOrLocal } from '../../../../src/family/extension/localHosts';
import type { HttpClient } from '../../../../src/family/extension/http';
import { ConcurrencyLimiter } from '../../../../src/family/extension/concurrency';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import type { PackageVersionDetails } from '../shared/model';
import { escapeModulePath, isValidLookupPath, isValidVersion } from '../shared/names';
import type { GoMod } from './goMod';
import { parseGoMod } from './goMod';
import { basicAuthorization, NO_NETRC } from '../../../../src/family/extension/netrc';
import type { Netrc } from '../../../../src/family/extension/netrc';
import { matchesPatterns } from './privatePaths';
import { compareVersions, isPseudoVersion, isPrerelease, parseVersion } from './versions';

/** The newest versions kept of a module's list; nobody picks among older ones from a sidebar. */
export const MAX_LISTED_VERSIONS = 1000;
/** More tags than any module has; a longer list is refused rather than read in part. */
const MAX_LIST_LINES = 100_000;
const MAX_LINE = 160;
const REQUESTS_AT_ONCE = 10;

/** A module the proxy does not have (a 404 or a 410, which Go reads the same way). */
export class NotFoundError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}

/**
 * A lookup that is not made, with the reason: the module is private, or no proxy of the user's can
 * be asked. It is never the same as the module being missing.
 */
export class SkippedError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'SkippedError';
  }
}

/**
 * A proxy this view asks. The address and any credential are held privately: only the host is ever
 * shown, and whether a credential is sent and from where (a place, never a value).
 */
export class ProxyAddress {
  public readonly kind = 'proxy' as const;
  /** Where the credential sent to this proxy is written; undefined when none is sent. */
  public readonly credentialFrom: '.netrc' | 'GOPROXY' | undefined;
  public readonly host: string;
  public readonly then: ',' | '|' | undefined;
  /**
   * How the proxy is asked when Go would send it a credential and this view does not ("without the
   * credential …, which …"). Its answers other than 200 are then not believed, and no later proxy
   * is asked: a 404 to a stranger may only mean it hides what it holds (point 5 of the family's
   * before-trust rule).
   */
  public readonly withheld: string | undefined;
  readonly #authorization: string | undefined;
  readonly #base: string;

  public constructor(
    base: string,
    host: string,
    then: ',' | '|' | undefined,
    credential?: { readonly authorization: string; readonly from: '.netrc' | 'GOPROXY' },
    withheld?: string,
  ) {
    this.#base = base;
    this.#authorization = credential?.authorization;
    this.credentialFrom = credential?.from;
    this.host = host;
    this.then = then;
    this.withheld = credential === undefined ? withheld : undefined;
  }

  /**
   * What to send for a path below the proxy: its address, and the credential's header when there is
   * one. For the client that asks, and nothing else.
   */
  public request(rest: string): {
    readonly headers?: Record<string, string>;
    readonly url: string;
  } {
    return {
      url: `${this.#base}/${rest}`,
      ...(this.#authorization === undefined
        ? {}
        : { headers: { authorization: this.#authorization } }),
    };
  }

  public toJSON(): { readonly host: string; readonly kind: 'proxy' } {
    return { host: this.host, kind: this.kind };
  }

  public toString(): string {
    return 'ProxyAddress';
  }
}

/**
 * Where a credential may come from, all of it the user's own. Nothing is sent to a proxy in a
 * workspace that is not trusted, so then neither is allowed: the proxies are asked as the public.
 */
export interface ProxyCredentials {
  /** The user's `.netrc`, matched against `host[:port]` as the address is written. */
  readonly netrc: Netrc;
  /** Whether a user name and password written in an entry of `GOPROXY` are sent. */
  readonly userinfo: boolean;
  /** Set when Go would send a credential this view does not: why, and how to know Go would. */
  readonly withheld?: Withholding;
}

export interface Withholding {
  /** Why a credential Go would send is not sent, as the end of a sentence after a comma. */
  readonly because: string;
  /**
   * Whether the user's `.netrc` has an entry Go would send to `host[:port]`. Asked only while the
   * chain is read, so no value of the file outlives it.
   */
  readonly netrcHas?: (hostPort: string) => boolean;
  /** `GOAUTH` runs a program or Git, which may give any proxy a credential. */
  readonly everyProxy?: boolean;
}

export const NO_CREDENTIALS: ProxyCredentials = { netrc: NO_NETRC, userinfo: false };

export type ProxyEntry =
  | ProxyAddress
  | { readonly kind: 'direct'; readonly then: ',' | '|' | undefined }
  | { readonly kind: 'off'; readonly then: ',' | '|' | undefined }
  | { readonly kind: 'unusable'; readonly reason: string; readonly then: ',' | '|' | undefined };

export class ProxyChain {
  public constructor(public readonly entries: readonly ProxyEntry[]) {}

  public toString(): string {
    return 'ProxyChain';
  }
}

/**
 * `GOPROXY` as Go reads it: entries split by `,` (go on after a 404 or 410) or `|` (go on after any
 * error), and the words `direct` and `off`. An entry that cannot be asked is kept, saying why in
 * words that hold no address: one that is not https (or http to this machine), has a query or
 * fragment, holds a user name or password that cannot be one header value, or is not an address. A
 * user name and password in an entry, and a `.netrc` entry for its host and port, are a credential
 * only if `credentials` allows it; otherwise the proxy is asked without one.
 */
export function parseProxyChain(
  value: string,
  credentials: ProxyCredentials = NO_CREDENTIALS,
): ProxyChain {
  const entries: ProxyEntry[] = [];
  let rest = value.slice(0, 8192);

  while (rest !== '') {
    const stop = rest.search(/[,|]/u);
    const text = (stop === -1 ? rest : rest.slice(0, stop)).trim();
    const then = stop === -1 ? undefined : (rest.charAt(stop) as ',' | '|');

    rest = stop === -1 ? '' : rest.slice(stop + 1);

    if (text !== '') {
      entries.push(entryOf(text, then, credentials));
    }
  }

  return new ProxyChain(entries);
}

function entryOf(
  text: string,
  then: ',' | '|' | undefined,
  credentials: ProxyCredentials,
): ProxyEntry {
  if (text === 'direct' || text === 'off') {
    return { kind: text, then };
  }

  let url: URL;

  try {
    url = new URL(text);
  } catch {
    return { kind: 'unusable', reason: 'an entry of GOPROXY is not an address', then };
  }

  const unusable = (reason: string): ProxyEntry => ({ kind: 'unusable', reason, then });

  if (!isSecureOrLocal(url)) {
    return unusable('a proxy in GOPROXY is not https, or is a folder');
  }

  if (url.search || url.hash) {
    return unusable('a proxy in GOPROXY has a query or fragment');
  }

  const base = `${url.origin}${url.pathname.replace(/\/+$/u, '')}`;

  const withheld = credentials.withheld;

  if (url.username || url.password) {
    // The address in the entry is a credential, and Go prints it (and sends it, whatever GOAUTH
    // says, as far as was read); here it is never kept whole.
    const authorization = credentials.userinfo ? userinfoOf(url) : undefined;
    const written = 'without the user name and password written in its GOPROXY entry';

    if (authorization !== undefined) {
      return new ProxyAddress(base, url.host, then, { authorization, from: 'GOPROXY' });
    }

    return new ProxyAddress(
      base,
      url.host,
      then,
      undefined,
      credentials.userinfo
        ? `${written}, which cannot be sent as one header value`
        : `${written}, ${withheld?.because ?? 'which this view does not send'}`,
    );
  }

  const fromNetrc = credentials.netrc.authorization(url.host);

  if (fromNetrc !== undefined) {
    return new ProxyAddress(base, url.host, then, { authorization: fromNetrc, from: '.netrc' });
  }

  return new ProxyAddress(
    base,
    url.host,
    then,
    undefined,
    withheld?.everyProxy
      ? `without a credential, ${withheld.because}`
      : withheld?.netrcHas?.(url.host)
        ? `without the credential your .netrc holds for it, ${withheld.because}`
        : undefined,
  );
}

/** The header for the user name and password written in an address, which are percent-encoded. */
function userinfoOf(url: URL): string | undefined {
  try {
    return basicAuthorization(decodeURIComponent(url.username), decodeURIComponent(url.password));
  } catch {
    return undefined;
  }
}

export interface ModuleListing {
  /** The module's version: the proxy's `@latest`, else the highest release. */
  readonly latest?: string;
  /** Newest first, without pseudo-versions or anything that is not a version. */
  readonly versions: readonly string[];
}

export interface ProxyOptions {
  readonly chain: ProxyChain;
  /** Whether the workspace is trusted, which is what lets a credential be sent; for the wording. */
  readonly trusted?: boolean;
  /** `GOPRIVATE` and `GONOPROXY`: modules matching either are never sent to a proxy. */
  readonly patterns: { readonly noProxy: string; readonly private: string };
}

/**
 * Asks the proxy chain the user configured about a module: the protocol's `list`, `@latest`, a
 * version's `.info` and its `.mod`. Nothing is asked for a private module or for text that a proxy
 * could not serve, and every error names a host and never an address, a user name or a body. There
 * is no `direct`: a module only version control could serve is a skipped lookup, not a missing one.
 */
export class ModuleProxy {
  private cache = new Map<string, Promise<unknown>>();
  private readonly limiter = new ConcurrencyLimiter(REQUESTS_AT_ONCE);

  public constructor(
    private readonly http: HttpClient,
    private readonly options: ProxyOptions,
  ) {}

  /**
   * Whether `GOPRIVATE` or `GONOPROXY` covers a module. Such a module is asked of no proxy, and its
   * path goes to no other third party either: the advisory check leaves it out.
   */
  public isPrivate(path: string): boolean {
    return (
      matchesPatterns(this.options.patterns.private, path) ||
      matchesPatterns(this.options.patterns.noProxy, path)
    );
  }

  /** Forgets every answer, so the next lookup asks again. */
  public expire(): void {
    this.cache = new Map();
  }

  public versions(path: string, signal?: AbortSignal): Promise<ModuleListing> {
    return this.remember(`list\u0000${path}`, async () => {
      this.allow(path);
      const [list, latest] = await Promise.all([
        this.fetch(path, 'list', signal),
        this.fetch(path, '@latest', signal).catch((error: unknown) => {
          // A proxy that lists the module but has no `@latest` for a stranger: the list decides,
          // and no later proxy is asked for it.
          if (
            error instanceof NotFoundError ||
            error instanceof SkippedError ||
            (error instanceof WithheldError && error.missing)
          ) {
            return undefined;
          }

          throw error;
        }),
      ]);
      const versions = readList(list);
      const named = latest === undefined ? undefined : readLatest(latest);
      const release = versions.find((version) => !isPrerelease(version));
      const chosen = named ?? release;

      return { versions, ...(chosen === undefined ? {} : { latest: chosen }) };
    });
  }

  public async versionInfo(
    path: string,
    version: string,
    signal?: AbortSignal,
  ): Promise<Pick<PackageVersionDetails, 'published' | 'version'>> {
    const { stamp } = await this.info(path, version, signal);

    return {
      version,
      ...(Number.isFinite(stamp) ? { published: new Date(stamp).toISOString().slice(0, 10) } : {}),
    };
  }

  /**
   * When a version was made, as the proxy's `.info` says (an ISO time, to the second). A requirement
   * pinned to a commit is compared with a release by it. Rejects when the proxy gives none.
   */
  public async versionTime(path: string, version: string, signal?: AbortSignal): Promise<string> {
    const { stamp } = await this.info(path, version, signal);

    if (!Number.isFinite(stamp)) {
      throw new Error('The proxy gave no time for this version.');
    }

    return new Date(stamp).toISOString();
  }

  /** The `.info` of a version, asked once however many ways its answer is read. */
  private info(
    path: string,
    version: string,
    signal?: AbortSignal,
  ): Promise<{ readonly stamp: number }> {
    return this.remember(`info\u0000${path}\u0000${version}`, async () => {
      this.allow(path, version);
      const body = await this.fetch(path, `${escapeCase(version)}.info`, signal);
      const parsed = parseJson(body);
      const answered = typeof parsed?.Version === 'string' ? parsed.Version : undefined;

      if (answered !== version) {
        throw new Error('The proxy answered for another version than the one asked.');
      }

      return { stamp: typeof parsed?.Time === 'string' ? Date.parse(parsed.Time) : Number.NaN };
    });
  }

  public moduleFile(path: string, version: string, signal?: AbortSignal): Promise<GoMod> {
    return this.remember(`mod\u0000${path}\u0000${version}`, async () => {
      this.allow(path, version);
      const body = await this.fetch(path, `${escapeCase(version)}.mod`, signal);

      try {
        return parseGoMod(body);
      } catch (error) {
        throw new Error(
          `The go.mod of ${path}@${version} could not be read: ${toErrorMessage(error)}`,
          { cause: error },
        );
      }
    });
  }

  /** A failed lookup is not kept, so asking again is a new request. */
  private remember<Value>(key: string, run: () => Promise<Value>): Promise<Value> {
    const known = this.cache.get(key);

    if (known) {
      return known as Promise<Value>;
    }

    const started = run();

    this.cache.set(key, started);
    started.catch(() => this.cache.delete(key));
    return started;
  }

  private allow(path: string, version?: string): void {
    if (!isValidLookupPath(path) || (version !== undefined && !isValidVersion(version))) {
      throw new SkippedError('This is not a module path that a module proxy could serve.');
    }

    if (matchesPatterns(this.options.patterns.private, path)) {
      throw new SkippedError('It is private (GOPRIVATE), so no proxy is asked about it.');
    }

    if (matchesPatterns(this.options.patterns.noProxy, path)) {
      throw new SkippedError('It is listed in GONOPROXY, so no proxy is asked about it.');
    }
  }

  /** One file of the protocol, from the first proxy that has it, by Go's rules for `,` and `|`. */
  private async fetch(path: string, file: string, signal?: AbortSignal): Promise<string> {
    const rest = `${escapeModulePath(path)}/${file.startsWith('@latest') ? file : `@v/${file}`}`;
    let failure: Error | undefined;
    let asked = false;

    for (const entry of this.options.chain.entries) {
      if (entry.kind === 'off') {
        throw new SkippedError('GOPROXY is off, so no proxy is asked.');
      }

      if (entry.kind === 'direct') {
        throw new SkippedError(
          'Only the version control host the module path names could have it, which this view does not ask.',
        );
      }

      if (entry.kind === 'unusable') {
        continue;
      }

      asked = true;

      try {
        const { headers, url } = entry.request(rest);
        // A request with a credential follows no redirect: a proxy that sends it elsewhere must not
        // be the way the credential reaches another host (Go sends none after a redirect, seen).
        const answer = await this.limiter.run(() =>
          this.http(url, { signal, ...(headers ? { headers, redirect: 'manual' as const } : {}) }),
        );

        if (answer.status === 200) {
          return await (answer.text ?? (async () => JSON.stringify(await answer.json())))();
        }

        if (entry.withheld !== undefined) {
          // Go would have sent a credential, so this is not the answer Go would get, and the path
          // must not go on to a proxy Go would never have asked (GO-1).
          throw new WithheldError(
            withheldAnswer(entry.host, answer.status, entry.withheld),
            answer.status === 404 || answer.status === 410,
          );
        }

        if (answer.status === 404 || answer.status === 410) {
          continue;
        }

        if (headers && answer.status >= 300 && answer.status < 400) {
          // Go follows it without the credential and takes that answer, so it would not go on to
          // the next proxy after `|`; this view cannot follow it, and so must not either.
          throw new RedirectRefusedError(
            `${entry.host} redirected the request, and the credential was not sent on.`,
          );
        }

        failure = new Error(
          refusal(entry.host, answer.status, entry.credentialFrom, this.options.trusted ?? true),
        );
      } catch (error) {
        if (
          error instanceof Error &&
          (error.name === 'AbortError' ||
            error instanceof WithheldError ||
            error instanceof RedirectRefusedError)
        ) {
          throw error;
        }

        failure = new Error(`${entry.host} could not be asked: ${toErrorMessage(error)}`);
      }

      if (entry.then !== '|') {
        throw failure;
      }
    }

    if (failure) {
      throw failure;
    }

    if (!asked) {
      throw new SkippedError('No proxy in GOPROXY can be asked by this view.');
    }

    throw new NotFoundError('The proxy does not have this module or version.');
  }
}

/** A request that carried a credential was redirected, and not followed: the lookup ends there. */
export class RedirectRefusedError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'RedirectRefusedError';
  }
}

/**
 * A proxy asked without the credential Go would send answered something other than 200. The chain
 * never goes on past it; `missing` says it was a 404 or 410, which is still not "not found".
 */
export class WithheldError extends Error {
  public constructor(
    message: string,
    public readonly missing: boolean,
  ) {
    super(message);
    this.name = 'WithheldError';
  }
}

function withheldAnswer(host: string, status: number, withheld: string): string {
  const hidden =
    status === 404 || status === 410
      ? ' A proxy can answer so only to hide what it holds from a stranger, so that is not taken for an answer, and no later proxy is asked.'
      : ' No later proxy is asked.';

  return `${host} answered ${String(status)} to a request ${withheld}.${hidden}`;
}

function refusal(
  host: string,
  status: number,
  credentialFrom: '.netrc' | 'GOPROXY' | undefined,
  trusted: boolean,
): string {
  if (status !== 401 && status !== 403) {
    return `${host} answered ${String(status)}.`;
  }

  if (credentialFrom !== undefined) {
    return `${host} answered ${String(status)}: it did not accept the credential from your ${credentialFrom}.`;
  }

  return trusted
    ? `${host} answered ${String(status)}. It may need a credential: Go reads one from a machine line for ${host} in your .netrc, and this view does the same.`
    : `${host} answered ${String(status)}. It may need a credential, which is sent only once you trust this workspace.`;
}

/** The proxy's `list`: one tag a line, of which only versions that are not pseudo-versions are kept. */
function readList(body: string): string[] {
  const found: {
    readonly text: string;
    readonly parsed: NonNullable<ReturnType<typeof parseVersion>>;
  }[] = [];
  let lines = 0;
  let start = 0;

  while (start <= body.length) {
    const next = body.indexOf('\n', start);
    const end = next === -1 ? body.length : next;
    const text = body.slice(start, Math.min(end, start + MAX_LINE + 1)).trim();

    start = end + 1;
    lines++;

    if (lines > MAX_LIST_LINES) {
      throw new Error(
        `The proxy listed more than ${String(MAX_LIST_LINES)} versions of this module, which this view does not read.`,
      );
    }

    const parsed = parseVersion(text);

    if (parsed && !isPseudoVersion(text)) {
      found.push({ parsed, text });
    }

    if (next === -1) {
      break;
    }
  }

  return found
    .sort((left, right) => compareVersions(right.text, left.text))
    .slice(0, MAX_LISTED_VERSIONS)
    .map((item) => item.text);
}

function readLatest(body: string): string | undefined {
  const version = parseJson(body)?.Version;
  return typeof version === 'string' && isValidVersion(version) ? version : undefined;
}

function parseJson(body: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(body);

    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The protocol writes an upper-case letter of a version as `!` and its lower case, too. */
function escapeCase(version: string): string {
  return version.replace(/[A-Z]/gu, (letter) => `!${letter.toLowerCase()}`);
}
