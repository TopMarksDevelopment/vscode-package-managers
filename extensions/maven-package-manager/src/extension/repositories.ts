import { createHash } from 'node:crypto';

import type { HttpClient, HttpRequestOptions } from '../../../../src/family/extension/http';
import { isSecureOrLocal } from '../../../../src/family/extension/localHosts';
import { MAX_POM_CHARACTERS } from './pomXml';

/**
 * A Maven repository this view asks: Maven Central itself, or a mirror or settings-profile
 * repository the user's own `settings.xml` declares. The address and the credential are held
 * privately: what leaves this class is the id the settings give it, its host, whether a credential
 * goes with its requests (never which, or what), and an opaque key. A credential is attached only
 * to a request whose address is below the repository's own, over https or to this machine, and no
 * request follows a redirect.
 */

export const CENTRAL_HOST = 'repo.maven.apache.org';
/** Maven's own default, fixed here: no setting, POM or workspace file changes it. */
export const CENTRAL_URL = `https://${CENTRAL_HOST}/maven2/`;

/**
 * Maven Central's own hosts: the one Maven uses, and the older name that still serves it. Central
 * never asks for a credential, so Maven never sends one there; neither does this view, whatever id
 * or kind the user's settings give an address at one of them.
 */
const CENTRAL_HOSTS: ReadonlySet<string> = new Set([CENTRAL_HOST, 'repo1.maven.org']);

/** Whether the address is on one of Central's hosts, in any case, on any port, with a final dot. */
export function isCentralHost(url: URL): boolean {
  return CENTRAL_HOSTS.has(url.hostname.toLowerCase().replace(/\.+$/u, ''));
}

/** Whether a credential goes with this repository's requests, said as a place, never a value. */
export type CredentialUse =
  | { readonly kind: 'none' }
  /** Sent: from a `<server>` of the same id, or the user name and password in the address. */
  | { readonly from: 'address' | 'server'; readonly kind: 'sent' }
  /** One is configured, and is not sent while the workspace is not trusted. */
  | { readonly kind: 'withheld' }
  /** One is configured and cannot be used here; `reason` is phrased and holds no value. */
  | { readonly kind: 'unusable'; readonly reason: string };

export interface RepositoryOptions {
  /** Maven Central itself, not a mirror of it: what OSV may be asked about rests on this. */
  readonly central: boolean;
  readonly credential: CredentialUse;
  /** What the settings call it (`central` for Central). */
  readonly id: string;
  /** Unique among the repositories of one read of the settings. */
  readonly key: string;
}

export class RemoteRepository {
  public readonly central: boolean;
  public readonly credential: CredentialUse;
  /** A digest of the address and credential, so an answer is kept per place and per credential. */
  public readonly fingerprint: string;
  public readonly host: string;
  public readonly id: string;
  public readonly key: string;
  readonly #authorization: string | undefined;
  readonly #base: URL;

  /**
   * `base` must end with `/` and hold no user info, query or fragment; `authorization` is the whole
   * header value. The caller has already checked the address may be asked at all.
   */
  public constructor(base: URL, authorization: string | undefined, options: RepositoryOptions) {
    if (authorization !== undefined && (options.central || isCentralHost(base))) {
      throw new Error('Maven Central itself is never sent a credential.');
    }

    this.#base = base;
    this.#authorization = authorization;
    this.central = options.central;
    this.credential = options.credential;
    this.id = options.id;
    this.key = options.key;
    this.host = base.host;
    this.fingerprint = createHash('sha256')
      .update(`${base.href}\n${authorization ?? ''}`)
      .digest('hex')
      .slice(0, 32);
  }

  /** How a message names it: "Maven Central", or the id and host, never the address. */
  public get label(): string {
    return this.central ? 'Maven Central' : `${this.id} (${this.host})`;
  }

  /**
   * The address of a path below the repository and what to send with it. The credential is decided
   * on the address actually built: it goes only when that address is still this repository's own
   * (the same origin, below its path), is https or this machine, and is not one of Central's hosts.
   */
  public request(relative: string): { readonly options: HttpRequestOptions; readonly url: string } {
    const url = new URL(relative, this.#base);
    const own =
      url.origin === this.#base.origin &&
      url.pathname.startsWith(this.#base.pathname) &&
      url.username === '' &&
      url.password === '';

    if (!own) {
      throw new Error(`A path that leaves ${this.label} was asked for.`);
    }

    return {
      options: {
        // A redirect is handed back and taken as a failure, so a credential never follows one.
        redirect: 'manual',
        ...(this.#authorization !== undefined && isSecureOrLocal(url) && !isCentralHost(url)
          ? { headers: { authorization: this.#authorization } }
          : {}),
      },
      url: url.href,
    };
  }

  /** Nothing of the address or credential when printed or turned into JSON. */
  public toJSON(): Record<string, unknown> {
    return { credential: this.credential, host: this.host, id: this.id, key: this.key };
  }
}

/** Maven Central, as the super POM declares it, with no credential. */
export function mavenCentral(): RemoteRepository {
  return new RemoteRepository(new URL(CENTRAL_URL), undefined, {
    central: true,
    credential: { kind: 'none' },
    id: 'central',
    key: 'central',
  });
}

/**
 * Whether the repository is asked without a credential the user's settings give it (withheld before
 * trust, or one this view cannot use). Its 404 may then only mean it hides what it holds from a
 * stranger, so it is never "not found", and the name is not passed on.
 */
export function askedWithoutItsCredential(repository: RemoteRepository): boolean {
  return repository.credential.kind === 'withheld' || repository.credential.kind === 'unusable';
}

export type RepositoryAnswer =
  | {
      /**
       * 401 or 403: the repository refused, which is never "not found"; or 404 from a repository
       * asked without the credential it would have had, which is not believed either.
       */
      readonly denied?: 401 | 403 | 404;
      readonly kind: 'failed';
      readonly reason: string;
    }
  | { readonly kind: 'found'; readonly text: string }
  | { readonly kind: 'notFound' };

/**
 * One GET of a file of a repository's. `what` names the file in the sentence that says it is too
 * large. A redirect is a failure, a 404 is "not there" and nothing else (unless the repository was
 * asked without its credential, when it is a failure that says so), a 401 or 403 is marked as
 * a refusal, and a failure names only the repository's id and host: the path holds coordinates,
 * a challenge's own words are never read, and an error is the client's own.
 */
export async function askRepository(
  http: HttpClient,
  repository: RemoteRepository,
  path: string,
  what: 'POM' | 'version list',
): Promise<RepositoryAnswer> {
  const name = repository.label;

  try {
    const { options, url } = repository.request(path);
    const response = await http(url, options);

    if (response.status === 404 && !askedWithoutItsCredential(repository)) {
      return { kind: 'notFound' };
    }

    if (response.status === 401 || response.status === 403 || response.status === 404) {
      return {
        denied: response.status,
        kind: 'failed',
        reason: deniedReason(repository, response.status),
      };
    }

    if (response.status >= 300 && response.status < 400) {
      return {
        kind: 'failed',
        reason: `${name} answered with a redirect, which is not followed.`,
      };
    }

    if (response.status !== 200 || !response.text) {
      return { kind: 'failed', reason: `${name} answered ${String(response.status)}.` };
    }

    const text = await response.text();

    return text.length > MAX_POM_CHARACTERS
      ? { kind: 'failed', reason: `Its ${what} on ${name} is larger than 2 MB.` }
      : { kind: 'found', text };
  } catch (error) {
    return {
      kind: 'failed',
      reason: `${repository.central ? `Maven Central (${repository.host})` : name} could not be reached${error instanceof Error && /timed out/u.test(error.message) ? ' in time' : ''}.`,
    };
  }
}

function deniedReason(repository: RemoteRepository, status: 401 | 403 | 404): string {
  const answered =
    status === 404
      ? `${repository.label} answered 404 to a request without the credential your settings give it, which may only mean it hides what it holds from a stranger, so nothing is taken from that and the name is asked of no other repository`
      : `${repository.label} answered ${String(status)}`;

  switch (repository.credential.kind) {
    case 'sent':
      return `${answered}: it did not accept the credential from your settings.`;
    case 'withheld':
      return `${answered}. The credential your settings give it is sent only once you trust this workspace.`;
    case 'unusable':
      return `${answered}. ${repository.credential.reason}`;
    case 'none':
      return `${answered}. It may need a credential: a <server> with the id ${repository.id} in your own settings.xml.`;
  }
}
