import { createHash } from 'node:crypto';
import { inspect } from 'node:util';

export const DEFAULT_REGISTRY = 'https://registry.npmjs.org';

export type Environment = Readonly<Record<string, string | undefined>>;

export interface ParsedNpmrc {
  /** Messages about entries that were skipped. They name a key, never a value, so are safe to show. */
  readonly problems: readonly string[];
  readonly entries: ReadonlyMap<string, string>;
  /** Where the file lives, carried through so a source can say which file declared it. */
  readonly origin?: string;
}

/** A registry the configuration names, and the file that named it (none for the built-in default). */
export interface RegistryDeclaration {
  readonly key: string;
  readonly origin?: string;
  readonly scope?: string;
  readonly url: string;
}

/**
 * Reads one `.npmrc`: `key = value` lines with `;` and `#` comments, quoted values and `${NAME}`
 * environment references in keys and values. An entry that names an unset variable is skipped
 * rather than used with a hole in it, because a half-expanded token or URL is never valid.
 *
 * `environment` is undefined for a file the user did not write, such as a repository's: its
 * references are not expanded, because the file would otherwise choose which of the user's
 * variables go into a credential or an address, and so to which host. An entry that has one is
 * skipped and says why.
 */
export function parseNpmrc(text: string, environment: Environment | undefined): ParsedNpmrc {
  const entries = new Map<string, string>();
  const problems: string[] = [];

  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();

    if (!line || line.startsWith(';') || line.startsWith('#') || line.startsWith('[')) {
      continue;
    }

    const separator = line.indexOf('=');

    if (separator < 0) {
      continue;
    }

    const rawKey = line.slice(0, separator).trim();
    const key = expandVariables(rawKey, environment);
    const value =
      'text' in key ? expandVariables(readValue(line.slice(separator + 1)), environment) : key;

    if (!('text' in key) || !('text' in value)) {
      const missing = 'missing' in key ? key.missing : 'missing' in value ? value.missing : 'unset';
      const reason =
        missing === 'withheld'
          ? 'it uses an environment variable, and only your own .npmrc may read your environment'
          : 'an environment variable it uses is not set';
      problems.push(`${rawKey} was skipped because ${reason}.`);
      continue;
    }

    entries.set(key.text, value.text);
  }

  return { entries, problems };
}

function readValue(raw: string): string {
  const value = raw.trim();
  const quote = value[0];

  if ((quote === '"' || quote === "'") && value.endsWith(quote) && value.length >= 2) {
    if (quote === "'") {
      return value.slice(1, -1);
    }

    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, -1);
    }
  }

  let result = '';

  for (let index = 0; index < value.length; index++) {
    const character = value[index] as string;

    if (character === '\\' && (value[index + 1] === ';' || value[index + 1] === '#')) {
      result += value[++index] as string;
    } else if (character === ';' || character === '#') {
      break;
    } else {
      result += character;
    }
  }

  return result.trim();
}

/**
 * `${NAME}` becomes the variable's value; `\${NAME}` stays literal. `unset` is a variable that is
 * not set, and `withheld` is any variable when there is no environment to read.
 *
 * It looks for each `${` and its `}` rather than matching a pattern with a run of backslashes in
 * front: the file is the repository's, and that pattern takes the square of a long run of them.
 */
function expandVariables(
  text: string,
  environment: Environment | undefined,
): { readonly text: string } | { readonly missing: 'unset' | 'withheld' } {
  let missing: 'unset' | 'withheld' | undefined;
  let expanded = '';
  let copied = 0;
  let search = 0;

  for (;;) {
    const open = text.indexOf('${', search);
    const close = open < 0 ? -1 : text.indexOf('}', open + 2);

    // Without a `}` after this one there is none for a later `${` either.
    if (close < 0) {
      break;
    }

    if (close === open + 2) {
      search = open + 1;
      continue;
    }

    let slashesFrom = open;

    while (slashesFrom > copied && text[slashesFrom - 1] === '\\') {
      slashesFrom -= 1;
    }

    const slashes = open - slashesFrom;
    const name = text.slice(open + 2, close);
    expanded += text.slice(copied, slashesFrom);

    if (slashes % 2 === 1) {
      expanded += text.slice(slashesFrom + 1, close + 1);
    } else {
      const value = environment?.[name];

      if (value === undefined) {
        missing ??= environment === undefined ? 'withheld' : 'unset';
      } else {
        expanded += '\\'.repeat(slashes) + value;
      }
    }

    copied = close + 1;
    search = copied;
  }

  return missing ? { missing } : { text: expanded + text.slice(copied) };
}

export interface Credential {
  readonly scheme: 'Basic' | 'Bearer';
  readonly secret: string;
}

/**
 * Where packages come from and how to sign in there: the default registry, a registry per scope,
 * and credentials keyed by registry location, exactly as `.npmrc` expresses them.
 *
 * Credentials are only ever handed to a request for the host that owns them, and never over plain
 * HTTP except to the local machine, so a registry URL in a repository cannot collect another
 * registry's token.
 */
export class RegistryConfig {
  public static forRegistry(registry: string): RegistryConfig {
    return new RegistryConfig(
      normaliseRegistry(registry) ?? DEFAULT_REGISTRY,
      new Map(),
      new Map(),
    );
  }

  public static readonly DEFAULT = RegistryConfig.forRegistry(DEFAULT_REGISTRY);

  /**
   * Held where printing the object cannot reach it: `inspect`, `JSON.stringify` and a template
   * string say nothing of it, as with Composer's credentials.
   */
  readonly #credentials: ReadonlyMap<string, Credential>;

  /**
   * Before the workspace is trusted every credential is withheld: the registries are still asked,
   * as a stranger would ask them, because the names asked are the repository's choice and a request
   * in the user's name is logged against the user and can make a proxying registry fetch them.
   */
  readonly #withheld: boolean;

  public constructor(
    public readonly defaultRegistry: string,
    private readonly scopes: ReadonlyMap<string, string>,
    credentials: ReadonlyMap<string, Credential>,
    private readonly origins: ReadonlyMap<string, string> = new Map(),
    withheld = false,
  ) {
    this.#credentials = credentials;
    this.#withheld = withheld;
  }

  /** The same registries, with every credential withheld, for a workspace that is not trusted. */
  public withholding(): RegistryConfig {
    return new RegistryConfig(
      this.defaultRegistry,
      this.scopes,
      this.#credentials,
      this.origins,
      true,
    );
  }

  /** Whether some credential is held back that a trusted workspace would send. */
  public get withholdsAny(): boolean {
    return this.#withheld && this.#credentials.size > 0;
  }

  /**
   * Whether a request to `url` goes without a credential the configuration holds for it. Such a
   * registry's 401, 403 or 404 says nothing about the package: it may only hide from a stranger.
   */
  public withholdsCredentialFor(url: string): boolean {
    return this.#withheld && this.credentialFor(url) !== undefined;
  }

  public toJSON(): string {
    return '[registry configuration]';
  }

  public toString(): string {
    return '[registry configuration]';
  }

  public [inspect.custom](): string {
    return '[registry configuration]';
  }

  /** The default registry, then each scope's, with the file that declared each. */
  public declarations(): RegistryDeclaration[] {
    const declaration = (key: string, url: string, scope?: string): RegistryDeclaration => {
      const origin = this.origins.get(key);
      return { key, url, ...(origin ? { origin } : {}), ...(scope ? { scope } : {}) };
    };

    return [
      declaration('registry', this.defaultRegistry),
      ...[...this.scopes]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([scope, url]) => declaration(`${scope}:registry`, url, scope)),
    ];
  }

  /** Whether requests to a registry are signed in. The credential itself is never exposed. */
  public hasCredentialFor(registry: string): boolean {
    return this.authorizationFor(`${registry}/`) !== undefined;
  }

  /**
   * Registries and which scopes use them, without any credential, to compare. Not to show: a
   * registry's path can hold a token, which is why the view is told a host.
   */
  public get routing(): string {
    return JSON.stringify([this.defaultRegistry, [...this.scopes].sort()]);
  }

  /**
   * Tells two configurations apart by everything that affects a request. It is a digest, so the
   * string a caller keeps to compare with holds no credential.
   */
  public get signature(): string {
    return createHash('sha256')
      .update(JSON.stringify([this.routing, [...this.#credentials].sort(), this.#withheld]))
      .digest('hex');
  }

  public get usesDefaultRegistry(): boolean {
    return this.defaultRegistry === DEFAULT_REGISTRY && this.scopes.size === 0;
  }

  public registryFor(name: string): string {
    if (name.startsWith('@')) {
      const scope = name.slice(0, name.indexOf('/'));
      return this.scopes.get(scope) ?? this.defaultRegistry;
    }

    return this.defaultRegistry;
  }

  /**
   * The `Authorization` header for a request to `url`, if a credential for its location exists and
   * the workspace is trusted.
   */
  public authorizationFor(url: string): string | undefined {
    const credential = this.#withheld ? undefined : this.credentialFor(url);
    return credential ? `${credential.scheme} ${credential.secret}` : undefined;
  }

  private credentialFor(url: string): Credential | undefined {
    let parsed: URL;

    try {
      parsed = new URL(url);
    } catch {
      return undefined;
    }

    if (!isSecureTransport(parsed)) {
      return undefined;
    }

    const segments = parsed.pathname.split('/').filter(Boolean);

    // The most specific location wins: //host/a/b/, then //host/a/, then //host/.
    for (let length = segments.length; length >= 0; length--) {
      const location = `//${parsed.host}/${segments.slice(0, length).join('/')}${length > 0 ? '/' : ''}`;
      const credential = this.#credentials.get(location);

      if (credential) {
        return credential;
      }
    }

    return undefined;
  }

  /** Locations that have a credential but would not be sent one, for a warning. */
  public insecureCredentialHosts(): string[] {
    const hosts = [this.defaultRegistry, ...this.scopes.values()]
      .filter((registry) => !isSecureTransport(new URL(registry)))
      .map((registry) => new URL(registry).host);

    return [...new Set(hosts)].filter((host) =>
      [...this.#credentials.keys()].some((location) => location.startsWith(`//${host}/`)),
    );
  }
}

function isSecureTransport(url: URL): boolean {
  return (
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  );
}

/** Registry URLs without credentials in the address, a trailing slash or a non-HTTP scheme. */
export function normaliseRegistry(value: string): string | undefined {
  try {
    const url = new URL(value);

    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) {
      return undefined;
    }

    return `${url.origin}${url.pathname.replace(/\/+$/u, '')}`;
  } catch {
    return undefined;
  }
}

/** A `//host/path/` key in the form requests are matched against. */
function normaliseLocation(location: string): string | undefined {
  try {
    const url = new URL(`https:${location}`);
    return `//${url.host}${url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`}`;
  } catch {
    return undefined;
  }
}

/**
 * Layers are applied in order, so a later one overrides an earlier one: user settings, then the
 * project's `.npmrc` files from the workspace folder down to the project.
 */
export function buildRegistryConfig(layers: readonly ParsedNpmrc[]): {
  readonly config: RegistryConfig;
  readonly problems: string[];
} {
  const entries = new Map<string, string>();
  const origins = new Map<string, string>();
  const problems: string[] = [];

  for (const layer of layers) {
    for (const [key, value] of layer.entries) {
      entries.set(key, value);

      if (layer.origin) {
        origins.set(key, layer.origin);
      } else {
        origins.delete(key);
      }
    }

    problems.push(...layer.problems);
  }

  let defaultRegistry = DEFAULT_REGISTRY;
  const scopes = new Map<string, string>();
  const parts = new Map<string, Map<string, string>>();

  for (const [key, value] of entries) {
    if (key === 'registry') {
      const registry = normaliseRegistry(value);

      if (registry) {
        defaultRegistry = registry;
      } else {
        problems.push('registry was ignored because it is not an http(s) URL without credentials.');
      }
    } else if (/^@[^:/]+:registry$/u.test(key)) {
      const registry = normaliseRegistry(value);

      if (registry) {
        scopes.set(key.slice(0, key.indexOf(':')), registry);
      } else {
        problems.push(`${key} was ignored because it is not an http(s) URL without credentials.`);
      }
    } else if (key.startsWith('//') && key.includes('/:')) {
      const split = key.lastIndexOf('/:');
      const location = normaliseLocation(key.slice(0, split + 1));

      if (location) {
        const properties = parts.get(location) ?? new Map<string, string>();
        properties.set(key.slice(split + 2), value);
        parts.set(location, properties);
      }
    } else if (key === '_authToken' || key === '_auth') {
      problems.push(
        `${key} without a registry prefix was ignored, as npm 7 and later ignore it. Use //host/:${key}.`,
      );
    }
  }

  const credentials = new Map<string, Credential>();

  for (const [location, properties] of parts) {
    const credential = credentialFrom(properties);

    if (credential === 'invalid') {
      problems.push(
        `The credential for ${location.slice(2).split('/')[0] ?? 'a host'} was ignored because it is malformed.`,
      );
    } else if (credential) {
      credentials.set(location, credential);
    }
  }

  return { config: new RegistryConfig(defaultRegistry, scopes, credentials, origins), problems };
}

function credentialFrom(
  properties: ReadonlyMap<string, string>,
): Credential | 'invalid' | undefined {
  const token = properties.get('_authToken');
  const auth = properties.get('_auth');
  const username = properties.get('username');
  const password = properties.get('_password');
  let credential: Credential | undefined;

  if (token) {
    credential = { scheme: 'Bearer', secret: token };
  } else if (auth) {
    credential = { scheme: 'Basic', secret: auth };
  } else if (username && password) {
    const decoded = Buffer.from(password, 'base64').toString('utf8');
    credential = {
      scheme: 'Basic',
      secret: Buffer.from(`${username}:${decoded}`, 'utf8').toString('base64'),
    };
  }

  // A line break in a secret would let it add headers to the request.
  return credential && /[\r\n\s]/u.test(credential.secret) ? 'invalid' : credential;
}
