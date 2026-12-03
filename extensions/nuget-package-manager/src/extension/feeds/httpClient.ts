import { ConcurrencyLimiter, raceAbort } from '../../../../../src/family/extension/concurrency';
import { farther, isSecureOrLocal } from '../../../../../src/family/extension/localHosts';
import type { AddressPlace } from '../../../../../src/family/extension/localHosts';
import {
  AddressRefusedError,
  describePlace,
  readBody,
  send as sendOverNetwork,
} from '../../../../../src/family/extension/transport';
import type { Sent, Transport } from '../../../../../src/family/extension/transport';

export interface HttpResponse {
  readonly body: Uint8Array;
  readonly contentType?: string;
  /**
   * Where the chain that got this answer is bound to (`farther`), for asking an address its body
   * names. A test's answer may leave it out.
   */
  readonly place?: AddressPlace;
  readonly status: number;
}

export interface HttpRequestOptions {
  readonly accept?: string;
  /**
   * For an address a feed named in a body: the place that answer's chain was bound to. The request
   * is refused before it is sent if its address is nearer.
   */
  readonly firstPlace?: AddressPlace | undefined;
  readonly maxBytes: number;
  readonly signal?: AbortSignal;
}

/** The HTTP port used by remote feeds, so tests can substitute a fake. */
export interface HttpClient {
  get(url: string, options: HttpRequestOptions): Promise<HttpResponse>;
}

export class FeedRequestError extends Error {
  public constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
  }
}

export class FeedAuthenticationError extends FeedRequestError {}

export class ResponseTooLargeError extends FeedRequestError {}

const DEFAULT_TIMEOUT_MS = 20_000;
const JSON_MAX_BYTES = 32 * 1024 * 1024;

const MAX_REDIRECTS = 5;
const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/**
 * A redirect is followed by hand, so each hop is judged before it is asked: to https, to this
 * machine, or within the origin of a plain-http feed the user configured. Letting `fetch` follow
 * and refusing a plain-http answer afterwards meant that request had already gone. It never leads
 * nearer than the feed's own address, judged on what a name resolves to where the connection is
 * made, as the shared client does (`mayLeadTo`).
 */
export function createFetchHttpClient(
  userAgent: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  transport: Transport = sendOverNetwork,
): HttpClient {
  return {
    async get(url, options) {
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
      const host = new URL(url).host;
      let current = url;
      let firstPlace = options.firstPlace;
      let response: Sent;

      for (let hop = 0; ; hop++) {
        try {
          response = await transport(current, {
            headers: { accept: options.accept ?? '*/*', 'user-agent': userAgent },
            signal,
            ...(firstPlace === undefined ? {} : { nearest: firstPlace }),
          });
        } catch (error) {
          if (error instanceof AddressRefusedError) {
            throw new FeedRequestError(
              hop === 0
                ? `A feed named an address on ${describePlace(error.place)}, which the request was not sent to, so it was not asked.`
                : `${host} redirected to ${describePlace(error.place)}, which the request was not sent to, so it was not followed.`,
            );
          }

          if (timeout.aborted && !options.signal?.aborted) {
            throw new FeedRequestError(`The request to ${host} timed out.`);
          }

          throw error;
        }

        firstPlace = farther(firstPlace, response.place);
        const location = response.header('location');

        if (!REDIRECTS.has(response.status) || location === undefined) {
          break;
        }

        response.cancel();

        if (hop === MAX_REDIRECTS) {
          throw new FeedRequestError(`${host} redirected too many times.`);
        }

        const next = followable(current, location);

        if (next === undefined) {
          throw new FeedRequestError(`${host} redirected to an insecure address.`);
        }

        current = next;
      }

      const contentType = response.header('content-type');

      try {
        return {
          body: await readBody(
            response,
            options.maxBytes,
            () =>
              new ResponseTooLargeError(`The response is larger than ${options.maxBytes} bytes.`),
          ),
          status: response.status,
          ...(contentType ? { contentType } : {}),
          ...(firstPlace === undefined ? {} : { place: firstPlace }),
        };
      } catch (error) {
        if (!(error instanceof FeedRequestError) && timeout.aborted && !options.signal?.aborted) {
          throw new FeedRequestError(`The request to ${host} timed out.`);
        }

        throw error;
      }
    },
  };
}

function followable(from: string, location: string): string | undefined {
  try {
    const next = new URL(location, from);

    return next.username === '' &&
      next.password === '' &&
      (isSecureOrLocal(next) || next.origin === new URL(from).origin)
      ? next.href
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Deduplicates concurrent requests, caches successful responses for a while and limits how many
 * requests run at once. Failures are never cached, so retrying after an error reaches the feed.
 */
export interface PlacedJson {
  readonly json: unknown;
  readonly place: AddressPlace | undefined;
}

export class FeedRequestCache {
  private readonly entries = new Map<string, { expires: number; value: Promise<unknown> }>();
  private readonly limiter = new ConcurrencyLimiter(8);

  public constructor(
    private readonly http: HttpClient,
    private readonly ttlMs = 10 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Resolves undefined for 404 responses. `within` is where the answer that named `url` was bound
   * to, when a feed named it.
   */
  public async getJson(url: string, signal?: AbortSignal, within?: AddressPlace): Promise<unknown> {
    return (await this.getPlacedJson(url, signal, within)).json;
  }

  /** The JSON, and where the chain that got it was bound to, for the addresses it names. */
  public getPlacedJson(
    url: string,
    signal?: AbortSignal,
    within?: AddressPlace,
  ): Promise<PlacedJson> {
    return this.cached(`json:${within ?? ''}:${url}`, signal, async (): Promise<PlacedJson> => {
      const response = await this.limiter.run(() =>
        this.http.get(url, {
          accept: 'application/json',
          firstPlace: within,
          maxBytes: JSON_MAX_BYTES,
        }),
      );
      const place = response.place;

      if (response.status === 404) {
        return { json: undefined, place };
      }

      assertSuccess(url, response.status);

      try {
        return { json: JSON.parse(new TextDecoder().decode(response.body)) as unknown, place };
      } catch {
        throw new FeedRequestError(`${new URL(url).host} returned invalid JSON.`);
      }
    }) as Promise<PlacedJson>;
  }

  /** Resolves undefined for 404 responses and bodies larger than the limit. */
  public getBytes(
    url: string,
    maxBytes: number,
    signal?: AbortSignal,
    within?: AddressPlace,
  ): Promise<Uint8Array | undefined> {
    return this.cached(`bytes:${within ?? ''}:${url}`, signal, async () => {
      try {
        const response = await this.limiter.run(() =>
          this.http.get(url, { firstPlace: within, maxBytes }),
        );

        if (response.status === 404) {
          return undefined;
        }

        assertSuccess(url, response.status);
        return response.body;
      } catch (error) {
        if (error instanceof ResponseTooLargeError) {
          return undefined;
        }

        throw error;
      }
    }) as Promise<Uint8Array | undefined>;
  }

  public clear(): void {
    this.entries.clear();
  }

  private cached(
    key: string,
    signal: AbortSignal | undefined,
    load: () => Promise<unknown>,
  ): Promise<unknown> {
    const existing = this.entries.get(key);

    if (existing && existing.expires > this.now()) {
      return raceAbort(existing.value, signal);
    }

    // The shared request is not tied to any one caller's signal so cancelling one search does not
    // fail another caller waiting on the same URL.
    const value = load();
    const entry = { expires: this.now() + this.ttlMs, value };
    this.entries.set(key, entry);
    value.catch(() => {
      if (this.entries.get(key) === entry) {
        this.entries.delete(key);
      }
    });
    return raceAbort(value, signal);
  }
}

function assertSuccess(url: string, status: number): void {
  const host = new URL(url).host;

  if (status === 401 || status === 403) {
    throw new FeedAuthenticationError(
      `${host} requires authentication, which the package manager does not support yet.`,
      status,
    );
  }

  if (status < 200 || status >= 300) {
    throw new FeedRequestError(`${host} responded with HTTP ${status}.`, status);
  }
}
