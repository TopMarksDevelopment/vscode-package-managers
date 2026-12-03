import { createHash } from 'node:crypto';
import { inspect } from 'node:util';

import { usableAddress } from './repositories';

/**
 * What an `auth.json` or `COMPOSER_AUTH` says that this manager uses: `http-basic` and `bearer`,
 * each keyed by the host it names. `github-oauth`, `gitlab-*` and the like belong to VCS access and
 * are not read. Values are secrets: they stay in this module's types and are never printed.
 */
export class AuthData {
  public constructor(
    basic: ReadonlyMap<string, { readonly password: string; readonly username: string }>,
    bearer: ReadonlyMap<string, string>,
  ) {
    entries.set(this, { basic, bearer });
  }

  /** The hosts that have an entry, which are not secret and are all this says about them. */
  public hosts(): { readonly basic: string[]; readonly bearer: string[] } {
    const { basic, bearer } = entries.get(this) ?? { basic: new Map(), bearer: new Map() };

    return { basic: [...basic.keys()], bearer: [...bearer.keys()] };
  }
}

/**
 * The secrets themselves are held here, not on the object, so printing or spreading one shows
 * nothing, and only `Credentials.from` can read them.
 */
const entries = new WeakMap<
  AuthData,
  {
    readonly basic: ReadonlyMap<string, { readonly password: string; readonly username: string }>;
    readonly bearer: ReadonlyMap<string, string>;
  }
>();

export const NO_AUTH = new AuthData(new Map(), new Map());

/** A header value is visible ASCII with no space, so a token cannot add a header of its own. */
const TOKEN = /^[!-~]+$/u;

export function parseAuth(value: unknown): AuthData {
  const root = asRecord(value);
  const basic = new Map<string, { password: string; username: string }>();
  const bearer = new Map<string, string>();

  for (const [host, entry] of Object.entries(asRecord(root['http-basic']))) {
    const { password, username } = asRecord(entry);

    if (typeof username === 'string' && username !== '' && typeof password === 'string') {
      basic.set(host.toLowerCase(), { password, username });
    }
  }

  for (const [host, token] of Object.entries(asRecord(root.bearer))) {
    if (typeof token === 'string' && TOKEN.test(token)) {
      bearer.set(host.toLowerCase(), token);
    }
  }

  return new AuthData(basic, bearer);
}

/**
 * The `Authorization` header to send to a URL, if any. A header is only ever produced for the exact
 * host (and port) an entry names, and only for a URL a request may go to at all: HTTPS, or HTTP to
 * this machine. Nothing else can read what is held: it is not enumerable, and printing it or
 * serialising it says nothing.
 */
export class Credentials {
  public static readonly none = new Credentials(new Map(), false);

  /** Later layers win for a host, as Composer's own merge does, and a bearer token beats basic. */
  public static from(...layers: readonly AuthData[]): Credentials {
    const basic = new Map<string, string>();
    const bearer = new Map<string, string>();

    for (const layer of layers) {
      const held = entries.get(layer);

      for (const [host, { password, username }] of held?.basic ?? []) {
        basic.set(
          host,
          `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`,
        );
      }

      for (const [host, token] of held?.bearer ?? []) {
        bearer.set(host, `Bearer ${token}`);
      }
    }

    return new Credentials(new Map([...basic, ...bearer]), false);
  }

  readonly #headers: ReadonlyMap<string, string>;
  readonly #withheld: boolean;

  private constructor(headers: ReadonlyMap<string, string>, withheld: boolean) {
    this.#headers = headers;
    this.#withheld = withheld;
  }

  /**
   * The same credentials, none of which is sent: what a workspace that is not trusted gets. A
   * manager asks as a stranger would until then, but still knows which hosts have one, so a
   * repository asked without it is not believed when it says it has nothing.
   */
  public withheld(): Credentials {
    return new Credentials(this.#headers, true);
  }

  public authorization(url: string): string | undefined {
    return this.#withheld ? undefined : this.#held(url);
  }

  public has(url: string): boolean {
    return this.authorization(url) !== undefined;
  }

  /** Whether a credential for the URL's host exists and is not sent, because trust is not granted. */
  public withholds(url: string): boolean {
    return this.#withheld && this.#held(url) !== undefined;
  }

  /** Tells two credentials for one URL apart without holding or showing either. */
  public fingerprint(url: string): string {
    const header = this.authorization(url);

    return header === undefined
      ? this.withholds(url)
        ? 'withheld'
        : ''
      : createHash('sha256').update(header).digest('hex');
  }

  #held(url: string): string | undefined {
    const address = usableAddress(url);

    return address.ok ? this.#headers.get(address.url.host) : undefined;
  }

  public toJSON(): string {
    return '[credentials]';
  }

  public toString(): string {
    return '[credentials]';
  }

  public [inspect.custom](): string {
    return '[credentials]';
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
