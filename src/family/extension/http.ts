import { farther, isSecureOrLocal } from './localHosts';
import type { AddressPlace } from './localHosts';
import { AddressRefusedError, describePlace, readBody, send as sendOverNetwork } from './transport';
import type { Transport } from './transport';

export interface HttpRequestOptions {
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly method?: 'GET' | 'POST';
  /**
   * `manual` hands back a redirect as it is, so the caller decides who the next request goes to.
   * Otherwise a GET is followed by hand, at most five hops, only to https or to this machine (and to
   * this machine only from an address on it), with no `authorization` header after the first hop;
   * a POST is never followed.
   */
  readonly redirect?: 'manual';
  /**
   * For a caller that follows a redirect by hand, or asks an address a registry named in a body:
   * the place the chain is bound to, which is the farthest any of its answers so far was in (see
   * `farther`). The request is refused before it is sent if its address, as written or as its name
   * resolves, is nearer than that.
   */
  readonly firstPlace?: AddressPlace | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface HttpResponse {
  /** The `cache-control` header, for a caller that keeps answers as long as the server allows. */
  readonly cacheControl?: string;
  /** The `etag` header, which a caller can send back as `if-none-match` to revalidate. */
  readonly etag?: string;
  readonly json: () => Promise<unknown>;
  /** Where a redirect points, as the server wrote it. */
  readonly location?: string;
  /**
   * Where the chain is bound to now, for a caller that follows a redirect by hand or asks an address
   * the body names: the farthest place of `firstPlace` and every address that answered.
   */
  readonly place?: AddressPlace;
  readonly status: number;
  /**
   * The body as text, under the same limits, for an answer that is not one JSON document (a sparse
   * index's newline-delimited lines). The fetch client always has it; a test's answer may not.
   */
  readonly text?: () => Promise<string>;
}

/** The one thing a registry client needs from the network, so tests can answer instead of it. */
export type HttpClient = (url: string, options?: HttpRequestOptions) => Promise<HttpResponse>;

export interface HttpLimits {
  /** The most a body may hold, in bytes, before it is read as JSON. */
  readonly maxBytes: number;
  /**
   * The most a request may take, from sending it to the last byte of the body, with every redirect
   * the shared client follows counted in it.
   */
  readonly timeoutMs: number;
}

/**
 * Registries and repositories are chosen by the repository being listed, and what they answer is
 * theirs to write: a body that never ends would fill the extension host's memory, and one that
 * never arrives would hold a lookup open for good. The largest packument is a few megabytes.
 */
export const DEFAULT_LIMITS: HttpLimits = { maxBytes: 32 * 1024 * 1024, timeoutMs: 30_000 };

/** As many hops as Composer's own client follows; a registry needs one or two. */
const MAX_REDIRECTS = 5;
const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/**
 * `fetch` would follow a redirect from https to plain http, to any host, and up to twenty times, so
 * whoever sits on a plain-http hop decides what the view shows. The family rule is that a request
 * follows a redirect only to https or to this machine. A credential is never carried on: a caller
 * that sends one asks for `manual` and decides again for each hop itself.
 *
 * A redirect never leads nearer than any address before it in the chain (`mayLeadTo`): to this
 * machine only from this machine, to a private network only from one or from this machine, and
 * never back once the chain has left for elsewhere. It is judged on the address a name resolves to,
 * where the connection is made (`transport.ts`).
 */
export function createFetchHttpClient(
  userAgent: string,
  limits: Partial<HttpLimits> = {},
  transport: Transport = sendOverNetwork,
): HttpClient {
  const sendBefore = sendOnce(userAgent, limits, transport);
  const { timeoutMs } = { ...DEFAULT_LIMITS, ...limits };

  return async (url, options = {}) => {
    const deadline = AbortSignal.timeout(timeoutMs);
    const send: HttpClient = (address, sending = {}) => sendBefore(address, sending, deadline);

    if (options.redirect === 'manual' || (options.method ?? 'GET') !== 'GET') {
      return send(url, options);
    }

    const headers = Object.fromEntries(
      Object.entries(options.headers ?? {}).filter(
        ([name]) => name.toLowerCase() !== 'authorization',
      ),
    );
    let current = url;
    let response = await send(current, options);
    let bound = farther(options.firstPlace, response.place);

    for (let hop = 0; REDIRECTS.has(response.status) && response.location !== undefined; hop++) {
      const from = new URL(current);

      if (hop === MAX_REDIRECTS) {
        throw new Error(`${from.host} redirected too many times, so the request was given up.`);
      }

      let next: URL;

      try {
        next = new URL(response.location, current);
      } catch {
        throw new Error(`${from.host} redirected the request to an address that cannot be read.`);
      }

      if (!isSecureOrLocal(next) || next.username !== '' || next.password !== '') {
        throw new Error(
          `${from.host} redirected the request to an address that is not https, so it was not followed.`,
        );
      }

      current = next.href;

      try {
        response = await send(current, { ...options, firstPlace: bound, headers });
        bound = farther(bound, response.place);
      } catch (error) {
        if (error instanceof AddressRefusedError) {
          throw new Error(
            `${from.host} redirected the request to ${describePlace(error.place)}, which it was not sent to, so it was not followed.`,
            { cause: error },
          );
        }

        throw error;
      }
    }

    return bound === undefined ? response : { ...response, place: bound };
  };
}

/** One request, never following a redirect, given up on (body and all) at `timeout`. */
function sendOnce(
  userAgent: string,
  limits: Partial<HttpLimits>,
  transport: Transport,
): (url: string, options: HttpRequestOptions, timeout: AbortSignal) => Promise<HttpResponse> {
  const { maxBytes } = { ...DEFAULT_LIMITS, ...limits };

  return async (url, options, timeout) => {
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    const timedOut = (error: unknown): Error | undefined =>
      timeout.aborted && !options.signal?.aborted && !(error instanceof RangeError)
        ? new Error(`The request to ${new URL(url).host} timed out.`)
        : undefined;
    let response: Awaited<ReturnType<Transport>>;

    try {
      response = await transport(url, {
        headers: { 'user-agent': userAgent, ...options.headers },
        method: options.method ?? 'GET',
        signal,
        ...(options.body === undefined ? {} : { body: options.body }),
        ...(options.firstPlace === undefined ? {} : { nearest: options.firstPlace }),
      });
    } catch (error) {
      throw timedOut(error) ?? error;
    }

    const location = response.header('location');
    const etag = response.header('etag');
    const cacheControl = response.header('cache-control');

    if (REDIRECTS.has(response.status)) {
      response.cancel();
    }

    const text = async (): Promise<string> => {
      try {
        return new TextDecoder().decode(
          await readBody(
            response,
            maxBytes,
            () => new RangeError(`The response is larger than ${String(maxBytes)} bytes.`),
          ),
        );
      } catch (error) {
        throw timedOut(error) ?? error;
      }
    };

    return {
      json: async () => JSON.parse(await text()) as unknown,
      place: response.place,
      status: response.status,
      text,
      ...(cacheControl === undefined ? {} : { cacheControl }),
      ...(etag === undefined ? {} : { etag }),
      ...(location === undefined ? {} : { location }),
    };
  };
}
