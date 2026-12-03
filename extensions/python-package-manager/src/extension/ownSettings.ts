import { isSecureOrLocal } from '../../../../src/family/extension/localHosts';
import { formatCount } from '../../../../src/family/text';
import type { KeyringChoice, OptionalReads, UserConfiguration } from './userConfig';
import { KEYRING_OFF } from './userConfig';

/**
 * The settings that decide where a password may go. Each is `application`-scoped in the manifest,
 * so VS Code takes it from the user's own settings and from nowhere else: not a workspace, not a
 * folder, and not the settings of a remote machine, which a repository's `devcontainer.json` can
 * write. They are read here through `inspect` all the same, and only the user's own value is taken:
 * whatever VS Code would surface for a workspace or a folder is never looked at.
 */
export const CREDENTIAL_SETTINGS = {
  keyring: 'topMarksPythonPackageManager.useKeyring',
  netrc: 'topMarksPythonPackageManager.useNetrc',
  trustedHosts: 'topMarksPythonPackageManager.trustedIndexHosts',
} as const;

/** What VS Code's `inspect` says of a setting. Only `globalValue` is the user's own. */
export interface InspectedSetting {
  readonly defaultValue?: unknown;
  readonly globalValue?: unknown;
  readonly workspaceFolderValue?: unknown;
  readonly workspaceValue?: unknown;
}

export type InspectSetting = (key: string) => InspectedSetting | undefined;

/** The value the user's own settings give a setting, whatever any other level says. */
export function ownSetting(inspect: InspectSetting, key: string): unknown {
  return inspect(key)?.globalValue;
}

const MAX_HOSTS = 100;
/** A DNS name or an IPv4 address in ASCII, or an IPv6 address in brackets, then perhaps a port. */
const HOST =
  /^((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)){0,126}|\[[0-9a-f:.]{2,45}\])(?::(\d{1,5}))?$/u;

/** One entry as `hostname:port`, the port empty when the entry names none; undefined if it is not one. */
function hostKey(entry: string): string | undefined {
  const text = entry.trim().toLowerCase();
  const match = text.length <= 261 ? HOST.exec(text) : null;

  if (!match?.[1]) {
    return undefined;
  }

  const port = match[2] === undefined ? undefined : Number(match[2]);

  if (port !== undefined && (port < 1 || port > 65535)) {
    return undefined;
  }

  try {
    // The spelling an address's own host comes back in (`127.1` is `127.0.0.1`).
    return `${new URL(`https://${match[1]}/`).hostname}:${port === undefined ? '' : String(port)}`;
  } catch {
    return undefined;
  }
}

/** The part of an address a host is matched by. */
export interface AddressHost {
  readonly hostname: string;
  /** As `URL` gives it: empty for the protocol's own port. */
  readonly port: string;
  readonly protocol: string;
}

/**
 * The hosts the user has said a password may be sent to when a project's own file declares the
 * index. Matched exactly: the whole host name, and the port. An entry with no port means the
 * address's standard port (443 for https, 80 for http to this machine); one with a port means that
 * port. There is no wildcard: `*.example.com` would also be every host anyone can register under
 * that name, such as a tenant's or a user-content subdomain, and a password is not sent on a guess.
 */
export class TrustedHosts {
  readonly #keys: ReadonlySet<string>;

  public constructor(keys: Iterable<string> = []) {
    this.#keys = new Set(keys);
  }

  public get size(): number {
    return this.#keys.size;
  }

  /** Whether an address as a file writes it is https, or http to this machine, at a listed host. */
  public hasAddress(text: string): boolean {
    let url: URL;

    try {
      url = new URL(text.trim());
    } catch {
      return false;
    }

    return (url.protocol === 'https:' || url.protocol === 'http:') && isSecureOrLocal(url)
      ? this.has(url)
      : false;
  }

  public has(address: AddressHost): boolean {
    const standard = address.protocol === 'https:' ? '443' : '80';
    const hostname = address.hostname.toLowerCase();

    return (
      this.#keys.has(`${hostname}:${address.port === '' ? standard : address.port}`) ||
      (address.port === '' && this.#keys.has(`${hostname}:`))
    );
  }
}

export interface CredentialSettings {
  /** Entries of the list that are not a host, which are not used. A count: an entry is never shown. */
  readonly ignoredHosts: number;
  /** Leave the user's own keyring choice in force when uv or Poetry is run. */
  readonly keyring: boolean;
  /** Read the user's `.netrc` for lookups. */
  readonly netrc: boolean;
  readonly trustedHosts: TrustedHosts;
}

export const NO_CREDENTIAL_SETTINGS: CredentialSettings = {
  ignoredHosts: 0,
  keyring: false,
  netrc: false,
  trustedHosts: new TrustedHosts(),
};

/**
 * Reads the three settings from the user's own level only. Anything of the wrong shape is off: a
 * switch is on only when it is `true`, and the list is the strings in it that are a host.
 */
export function readCredentialSettings(inspect: InspectSetting): CredentialSettings {
  const list = ownSetting(inspect, CREDENTIAL_SETTINGS.trustedHosts);
  const entries = Array.isArray(list) ? (list as unknown[]).slice(0, MAX_HOSTS) : [];
  const keys = entries.map((entry) => (typeof entry === 'string' ? hostKey(entry) : undefined));
  const valid = keys.filter((key) => key !== undefined);

  return {
    ignoredHosts: (Array.isArray(list) ? list.length : 0) - valid.length,
    keyring: ownSetting(inspect, CREDENTIAL_SETTINGS.keyring) === true,
    netrc: ownSetting(inspect, CREDENTIAL_SETTINGS.netrc) === true,
    trustedHosts: new TrustedHosts(valid),
  };
}

/** Said when the list of trusted hosts holds something that is not a host; no entry is repeated. */
export function ignoredHostsWarning(count: number): string {
  return `${formatCount(count, 'entry', 'entries')} of ${CREDENTIAL_SETTINGS.trustedHosts} ${count === 1 ? 'is' : 'are'} not a host name, or a host name and a port, and ${count === 1 ? 'is' : 'are'} not used. A host is matched exactly: no address, no path and no wildcard.`;
}

/**
 * Which of the user's files beyond `pip.conf` and `uv.toml` are opened: each only because the
 * setting that uses it is on. `.netrc` for lookups, Poetry's `auth.toml` and the values of the
 * name-keyed variables once a host is trusted, and the keyring choice when the tools are to keep it.
 */
export function optionalReadsOf(settings: CredentialSettings): OptionalReads {
  return {
    keyring: settings.keyring,
    namedCredentials: settings.trustedHosts.size > 0,
    netrc: settings.netrc,
  };
}

/** The keyring uv and Poetry are run with: off, unless the setting is on, and then the user's own. */
export function keyringOf(
  settings: CredentialSettings,
  user: Pick<UserConfiguration, 'keyring'>,
): KeyringChoice {
  return settings.keyring ? (user.keyring ?? KEYRING_OFF) : KEYRING_OFF;
}
