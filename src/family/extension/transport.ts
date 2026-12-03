import { lookup as dnsLookup } from 'node:dns';
import type { LookupAddress } from 'node:dns';
import { Agent as HttpAgent, request as httpRequest } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';
import { pipeline } from 'node:stream';
import type { Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

import { mayLeadTo, placeOfAddress, placeOfHost } from './localHosts';
import type { AddressPlace } from './localHosts';
import { vsCodeProxySupport } from './proxySupport';
import type { ProxySupport } from './proxySupport';

export interface SendOptions {
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly method?: 'GET' | 'POST';
  /**
   * The nearest place the address may be in. An address nearer than this, as written or as its name
   * resolves, is refused before anything is sent. Left out, the address may be anywhere.
   */
  readonly nearest?: AddressPlace;
  readonly signal?: AbortSignal | undefined;
}

/** An answer whose head has arrived and whose body has not been read. */
export interface Sent {
  readonly body: AsyncIterable<Uint8Array>;
  /** Stops the body, for an answer that is not read (a redirect). */
  readonly cancel: () => void;
  readonly header: (name: string) => string | undefined;
  /**
   * Where the address is, for judging where a redirect from it may lead. A name counts as this
   * machine only when it is `localhost` or under it: one that only connected to this machine may
   * have gone through a proxy here, so it counts as a private network at most.
   */
  readonly place: AddressPlace;
  readonly status: number;
}

/** Sends one request and never follows a redirect: a caller decides where the next one goes. */
export type Transport = (url: string, options: SendOptions) => Promise<Sent>;

/** Resolves a name to every address it has, as `dns.lookup` with `all` does. */
export type Resolve = (
  hostname: string,
  callback: (error: Error | null, addresses: LookupAddress[]) => void,
) => void;

/** A request refused because its address is nearer than it may be. */
export class AddressRefusedError extends Error {
  public constructor(public readonly place: AddressPlace) {
    super(`The address is ${describePlace(place)}, which this request may not reach.`);
  }
}

export function describePlace(place: AddressPlace): string {
  return place === 'thisMachine'
    ? 'this machine'
    : place === 'privateNetwork'
      ? 'a private network'
      : 'elsewhere';
}

/**
 * The ports the Fetch standard never lets a request reach, as `fetch` refused them: mail, chat,
 * file sharing and other services that might take a request's lines as commands.
 */
const BAD_PORTS: ReadonlySet<string> = new Set(
  [
    1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102,
    103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465,
    512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993,
    995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668,
    6669, 6679, 6697, 10080,
  ].map(String),
);

/** Statuses whose answer never has a body, whatever its headers say. */
const BODILESS: ReadonlySet<number> = new Set([204, 304]);

const resolveAll: Resolve = (hostname, callback) => {
  dnsLookup(hostname, { all: true }, callback);
};

/**
 * Requests go through Node's `http` and `https` rather than `fetch` because a name's addresses must
 * be judged where the connection is made: checking a name first and letting `fetch` resolve it
 * again would let a name that changes its answer pass the check and connect to this machine. Each
 * place has its own connection pool, whose lookup refuses a nearer address, so a connection kept
 * open for a request that might go anywhere is never reused for one that must not.
 *
 * VS Code patches `http.request` and `https.request` in the extension host. With
 * `http.proxySupport` at `override`, its default, it replaces the agent a request brings; at `on`
 * it uses the proxy only for a request that brings none, so at `on` none is brought, or the user's
 * proxy would never be used. The guarded `lookup` is given in the request's own options too, which
 * a direct connection VS Code makes still uses; and the pools are then VS Code's, shared with every
 * extension, so a connection this transport made that reached this machine or a private network by
 * name is closed after its answer rather than left there for a request that must not reach it.
 *
 * What it does not see: a proxy VS Code puts in front of a request resolves the name itself, so
 * there only an address written in the URL is judged; and a connection another extension left in VS
 * Code's pool may be reused without a lookup.
 */
export function createTransport(
  resolve: Resolve = resolveAll,
  options: { readonly proxySupport?: () => ProxySupport | undefined } = {},
): Transport {
  const proxySupport = options.proxySupport ?? vsCodeProxySupport;
  const lookups = new Map<AddressPlace, LookupFunction>();
  const lookupFor = (nearest: AddressPlace): LookupFunction => {
    let lookup = lookups.get(nearest);

    if (!lookup) {
      lookup = guardedLookup(resolve, nearest);
      lookups.set(nearest, lookup);
    }

    return lookup;
  };
  const agents = new Map<string, HttpAgent>();
  const agentFor = (secure: boolean, nearest: AddressPlace): HttpAgent => {
    const key = `${String(secure)}:${nearest}`;
    let agent = agents.get(key);

    if (!agent) {
      const options = { keepAlive: true, lookup: lookupFor(nearest) };
      agent = secure ? new HttpsAgent(options) : new HttpAgent(options);
      agents.set(key, agent);
    }

    return agent;
  };

  return async (url, options) => {
    const target = new URL(url);

    // As `fetch` did: a user name or password in an address is never sent, as a header or at all.
    if (target.username !== '' || target.password !== '') {
      throw new TypeError(`An address that holds a user name or password is not asked.`);
    }

    const nearest = options.nearest ?? 'thisMachine';
    const written = placeOfHost(target.hostname);

    // An address written as an IP is never looked up, so it is judged here.
    if (written !== undefined && !mayLeadTo(nearest, written)) {
      throw new AddressRefusedError(written);
    }

    const secure = target.protocol === 'https:';

    if (!secure && target.protocol !== 'http:') {
      throw new Error(`${target.protocol} is not a protocol a request is sent over.`);
    }

    if (BAD_PORTS.has(target.port)) {
      throw new Error(`Port ${target.port} is one a request is never sent to.`);
    }

    // At `on`, VS Code applies the user's proxy only to a request with no agent of its own.
    const agent = proxySupport() === 'on' ? undefined : agentFor(secure, nearest);
    let ownAgent = agent !== undefined;
    const response = await new Promise<IncomingMessage>((resolveResponse, reject) => {
      const request = (secure ? httpsRequest : httpRequest)(
        {
          ...(agent === undefined ? {} : { agent }),
          headers: {
            'accept-encoding': 'gzip, deflate, br',
            ...options.headers,
            ...(options.body === undefined
              ? {}
              : { 'content-length': String(Buffer.byteLength(options.body)) }),
          },
          hostname: target.hostname.replace(/^\[(.*)\]$/u, '$1'),
          // Also here, not only in the agent's options: VS Code may replace the agent.
          lookup: lookupFor(nearest),
          method: options.method ?? 'GET',
          path: `${target.pathname}${target.search}`,
          ...(target.port === '' ? {} : { port: Number(target.port) }),
          ...(options.signal ? { signal: options.signal } : {}),
        },
        resolveResponse,
      );

      // Node keeps the agent a request went out on as `agent`, which its types leave out.
      ownAgent =
        agent !== undefined &&
        (request as typeof request & { readonly agent?: unknown }).agent === agent;
      request.on('error', reject);
      request.end(options.body);
    });

    const body = decoded(response);
    const socket = response.socket;
    const remote = socket.remoteAddress;
    const connected = remote === undefined ? 'elsewhere' : placeOfAddress(remote);

    // In a pool this transport does not own, a connection that reached somewhere near is not kept,
    // so it never serves a later request that must not reach it without a lookup.
    if (!ownAgent && connected !== 'elsewhere') {
      response.once('end', () => socket.destroy());
    }

    return {
      body,
      cancel: () => {
        response.destroy();
        body.destroy();
      },
      header: (name) => {
        const value = response.headers[name.toLowerCase()];
        return Array.isArray(value) ? value.join(', ') : value;
      },
      place: written ?? (connected === 'thisMachine' ? 'privateNetwork' : connected),
      status: response.statusCode ?? 0,
    };
  };
}

/** The transport every client of the family uses; tests make their own. */
export const send: Transport = createTransport();

/**
 * Every address a name has is judged, not only the one that will be tried first, since a
 * connection may fall back from one to another.
 */
function guardedLookup(resolve: Resolve, nearest: AddressPlace): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, (error, addresses) => {
      if (error) {
        callback(error, '', 0);
        return;
      }

      const tooNear = addresses
        .map((each) => placeOfAddress(each.address))
        .find((place) => !mayLeadTo(nearest, place));

      if (tooNear !== undefined) {
        callback(new AddressRefusedError(tooNear), '', 0);
        return;
      }

      const usable = addresses.filter((each) => !options.family || options.family === each.family);
      const [first] = usable;

      if (first === undefined) {
        callback(
          Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }),
          '',
          0,
        );
        return;
      }

      if (options.all) {
        (callback as unknown as (error: null, addresses: LookupAddress[]) => void)(null, usable);
        return;
      }

      callback(null, first.address, first.family);
    });
  };
}

function decoded(response: IncomingMessage): Readable {
  // An answer with no body has nothing to decode, and a decoder would fail on nothing.
  if (BODILESS.has(response.statusCode ?? 0) || response.headers['content-length'] === '0') {
    return response;
  }

  const encoding = (response.headers['content-encoding'] ?? '').trim().toLowerCase();
  const decoder =
    encoding === 'gzip' || encoding === 'x-gzip'
      ? createGunzip()
      : encoding === 'deflate'
        ? createInflate()
        : encoding === 'br'
          ? createBrotliDecompress()
          : undefined;

  if (!decoder) {
    return response;
  }

  return pipeline(response, decoder, () => undefined);
}

/**
 * The body, or the error `tooLarge` makes as soon as it is known to be, or to have become, larger
 * than allowed. One that declares a length over the bound is refused before it is read.
 */
export async function readBody(
  sent: Sent,
  maxBytes: number,
  tooLarge: () => Error,
): Promise<Uint8Array> {
  const declared = Number(sent.header('content-length'));

  if (Number.isFinite(declared) && declared > maxBytes) {
    sent.cancel();
    throw tooLarge();
  }

  const chunks: Uint8Array[] = [];
  let length = 0;

  for await (const chunk of sent.body) {
    length += chunk.byteLength;

    if (length > maxBytes) {
      sent.cancel();
      throw tooLarge();
    }

    chunks.push(chunk);
  }

  const body = new Uint8Array(length);
  let offset = 0;

  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return body;
}
