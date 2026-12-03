import path from 'node:path';

import type { Netrc } from '../../../../src/family/extension/netrc';
import { MAX_NETRC_CHARACTERS, parseNetrc } from '../../../../src/family/extension/netrc';
import type { NamedRepository } from './gitAddresses';
import { isTable, own, parseToml, stringOf } from './toml';

/**
 * The indexes the user's own configuration names: the environment and the user's `pip.conf` and
 * `uv.toml`. None of it comes from the workspace. An address here is as the user wrote it and can
 * hold a user name and password, so this object never leaves the host and is never logged: what is
 * asked, shown and sent is decided from it elsewhere.
 */
export interface UserIndex {
  readonly address: string;
  /**
   * What the user's environment gives for an index of this name (`UV_INDEX_<NAME>_USERNAME` and
   * `_PASSWORD`). Only for an index the user's own configuration declares; never shown or logged.
   */
  readonly credential?: { readonly password: string; readonly username: string };
  /** It replaces PyPI (pip's `index-url`, uv's default index) rather than being asked beside it. */
  readonly default: boolean;
  /** uv's name for it, which is what a credential variable is keyed by. */
  readonly name?: string;
  readonly origin: 'environment' | 'file';
}

export interface UserToolConfiguration {
  /** The user's own file that named an index, which the Sources tab can open; never the workspace's. */
  readonly file?: string;
  readonly indexes: readonly UserIndex[];
  /** pip's `no-index`: no index is asked at all. */
  readonly noIndex: boolean;
}

/** A user name and a password, as the user's own configuration gives them for an index's name. */
export interface NamedCredential {
  readonly password: string;
  readonly username: string;
}

/**
 * What the user's own configuration holds for an index by its name: `UV_INDEX_<NAME>_*` and
 * `POETRY_HTTP_BASIC_<NAME>_*` in the environment, and Poetry's own `auth.toml`. The values are in a
 * private field and the object prints as nothing; the one way to read one is to ask for a tool's
 * index by name, which the index book does when it decides what may be sent where.
 */
export class NamedCredentials {
  readonly #values: ReadonlyMap<string, NamedCredential>;

  public constructor(values: ReadonlyMap<string, NamedCredential> = new Map()) {
    this.#values = values;
  }

  /**
   * For uv and for Poetry's environment the name is compared as each tool spells its variable
   * (`variableName`); an entry of Poetry's `auth.toml` by the name as written.
   */
  public of(tool: 'poetry' | 'uv', name: string): NamedCredential | undefined {
    return (
      this.#values.get(`${tool}:${variableName(tool, name)}`) ??
      (tool === 'poetry' ? this.#values.get(`poetry-file:${name}`) : undefined)
    );
  }

  public toJSON(): Record<string, never> {
    return {};
  }

  public toString(): string {
    return 'NamedCredentials';
  }
}

/**
 * A name as each tool spells it in a variable: uv's `UV_INDEX_<NAME>_PASSWORD` upper case with
 * every other character as `_` (uv's `EnvVars`); Poetry's `POETRY_HTTP_BASIC_<NAME>_PASSWORD` upper
 * case with only `-` as `_`, as Poetry 2.4.3's `Config.get` joins its keys (`config.py:344`), so a
 * `.` is kept. The runner and every lookup use this one spelling.
 */
export function variableName(tool: 'poetry' | 'uv', name: string): string {
  const upper = name.toUpperCase();

  return tool === 'uv' ? upper.replaceAll(/[^A-Z0-9]/gu, '_') : upper.replaceAll('-', '_');
}

/**
 * The keyring each tool would use by the user's own choice, leaving out whatever a project's files
 * say: uv's provider from `UV_KEYRING_PROVIDER`, else the user's `uv.toml`, else uv's default
 * (disabled); Poetry's from `POETRY_KEYRING_ENABLED`, else the user's `config.toml`, else Poetry's
 * default (enabled).
 */
export interface KeyringChoice {
  readonly poetry: boolean;
  readonly uv: 'disabled' | 'subprocess';
}

/** Both off: what every change is run with unless the user's own setting says otherwise. */
export const KEYRING_OFF: KeyringChoice = { poetry: false, uv: 'disabled' };

/** Which of the user's files beyond `pip.conf` and `uv.toml` are read, each only when a setting asks. */
export interface OptionalReads {
  /** The user's own keyring choice, which means Poetry's `config.toml`. */
  readonly keyring?: boolean;
  /** The user's `.netrc`. */
  readonly netrc?: boolean;
  /** Poetry's `auth.toml`, and the values of the name-keyed variables. */
  readonly namedCredentials?: boolean;
}

export interface UserConfiguration {
  /** The user's own keyring choice, read only when the setting that uses it is on. */
  readonly keyring?: KeyringChoice;
  /** The values for `namedCredentials` and for Poetry's `auth.toml`, read only when a host is trusted. */
  readonly named?: NamedCredentials;
  /** The user's `.netrc`, read only when the setting that uses it is on. */
  readonly netrc?: Netrc;
  /**
   * The index names the user's environment holds a credential for, as `uv:NAME` or `poetry:NAME`
   * in the spelling of the variable (`UV_INDEX_<NAME>_PASSWORD`, `POETRY_HTTP_BASIC_<NAME>_PASSWORD`).
   * Names only, never a value: they say where the tool would send a credential that this view does
   * not, so an index's "no such package" there is not taken for an answer.
   */
  readonly namedCredentials?: readonly string[];
  readonly pip: UserToolConfiguration;
  /**
   * The repositories the user's own Poetry configuration names, by name and address: the
   * `[repositories]` of its `config.toml` and every `POETRY_REPOSITORIES_<NAME>_URL`. Read whatever
   * the settings say, as `pip.conf` is: never sent, only compared with a project's git addresses,
   * whose path Poetry matches to these to choose a credential. The file holds no password.
   */
  readonly poetryRepositories?: readonly NamedRepository[];
  readonly uv: UserToolConfiguration;
}

export interface UserConfigurationSources {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  readonly platform: NodeJS.Platform;
  /** What else to read, each only because a setting of the user's own asks for it. */
  readonly optional?: OptionalReads;
  /** The text of a file up to a size, or undefined when there is none. */
  readonly readFile: (fsPath: string, maxCharacters: number) => Promise<string | undefined>;
}

const MAX_CONFIG_CHARACTERS = 1024 * 1024;
const MAX_INDEXES = 200;
const MAX_ADDRESS = 4096;

export const NO_USER_CONFIGURATION: UserConfiguration = {
  pip: { indexes: [], noIndex: false },
  uv: { indexes: [], noIndex: false },
};

export async function readUserConfiguration(
  sources: UserConfigurationSources,
): Promise<UserConfiguration> {
  const read = sources.optional ?? {};
  const [pip, uv, netrc, poetryAuth, poetryKeyring, poetryRepositories] = await Promise.all([
    readPip(sources),
    readUv(sources),
    read.netrc ? readNetrc(sources) : undefined,
    read.namedCredentials ? readPoetryAuth(sources) : undefined,
    read.keyring ? readPoetryKeyring(sources) : undefined,
    readPoetryRepositories(sources),
  ]);
  const names = namedCredentials(sources.env);

  return {
    namedCredentials: [
      ...names,
      // An entry of `auth.toml` is one more name Poetry would authenticate under.
      ...[...(poetryAuth?.keys() ?? [])].map((name) => `poetry:${variableName('poetry', name)}`),
    ]
      .filter((name, index, all) => all.indexOf(name) === index)
      .sort(),
    pip: pip.configuration,
    ...(poetryRepositories.length > 0 ? { poetryRepositories } : {}),
    uv: uv.configuration,
    ...(poetryKeyring === undefined
      ? {}
      : { keyring: { poetry: poetryKeyring, uv: uvKeyring(sources.env, uv.keyringProvider) } }),
    ...(poetryAuth === undefined
      ? {}
      : { named: new NamedCredentials(namedValues(sources.env, names, poetryAuth)) }),
    ...(netrc === undefined ? {} : { netrc }),
  };
}

/** The values of the name-keyed variables, and under them the entries of Poetry's `auth.toml`. */
function namedValues(
  env: Readonly<Record<string, string | undefined>>,
  names: readonly string[],
  poetryAuth: ReadonlyMap<string, NamedCredential>,
): Map<string, NamedCredential> {
  const values = new Map<string, NamedCredential>();

  for (const name of names) {
    const [tool, key] = name.split(':');
    const prefix = tool === 'uv' ? 'UV_INDEX' : 'POETRY_HTTP_BASIC';

    values.set(name, {
      password: env[`${prefix}_${key ?? ''}_PASSWORD`] ?? '',
      username: env[`${prefix}_${key ?? ''}_USERNAME`] ?? '',
    });
  }

  for (const [name, credential] of poetryAuth) {
    values.set(`poetry-file:${name}`, credential);
  }

  return values;
}

/**
 * The files Python's tools read a `.netrc` from (read: `NETRC`, else `.netrc` in the home folder,
 * else `_netrc` there, on every platform). A path that is not absolute would be resolved in whichever
 * folder the host runs in, so it is not read.
 */
export function netrcFiles({ env, home, platform }: UserConfigurationSources): string[] {
  const flavour = platform === 'win32' ? path.win32 : path.posix;
  const files = env.NETRC
    ? [env.NETRC]
    : home
      ? [flavour.join(home, '.netrc'), flavour.join(home, '_netrc')]
      : [];

  return files.filter((file) => flavour.isAbsolute(file));
}

async function readNetrc(sources: UserConfigurationSources): Promise<Netrc | undefined> {
  for (const file of netrcFiles(sources)) {
    const text = await sources.readFile(file, MAX_NETRC_CHARACTERS);

    if (text !== undefined) {
      // A file over the size is not a `.netrc` anyone wrote, and half of one is not read.
      return text.length > MAX_NETRC_CHARACTERS ? undefined : parseNetrc(text);
    }
  }

  return undefined;
}

/**
 * Poetry's own configuration folder (seen on Linux with Poetry 2.4.3, `POETRY_CONFIG_DIR` included;
 * the macOS and Windows places are read from its documentation).
 */
function poetryFile(
  { env, home, platform }: UserConfigurationSources,
  name: string,
): string | undefined {
  const flavour = platform === 'win32' ? path.win32 : path.posix;
  const folder = env.POETRY_CONFIG_DIR
    ? env.POETRY_CONFIG_DIR
    : platform === 'win32'
      ? env.APPDATA
        ? flavour.join(env.APPDATA, 'pypoetry')
        : undefined
      : platform === 'darwin'
        ? flavour.join(home, 'Library', 'Application Support', 'pypoetry')
        : flavour.join(env.XDG_CONFIG_HOME || flavour.join(home, '.config'), 'pypoetry');

  return folder !== undefined && flavour.isAbsolute(folder)
    ? flavour.join(folder, name)
    : undefined;
}

async function poetryTable(
  sources: UserConfigurationSources,
  file: string,
  table: string,
): Promise<Record<string, unknown> | undefined> {
  const location = poetryFile(sources, file);
  const text =
    location === undefined ? undefined : await sources.readFile(location, MAX_CONFIG_CHARACTERS);

  if (text === undefined) {
    return undefined;
  }

  try {
    const found = own(parseToml(text, MAX_CONFIG_CHARACTERS), table);

    return isTable(found) ? found : undefined;
  } catch {
    // A file that is not TOML holds nothing this view uses, and its error is never repeated.
    return undefined;
  }
}

/**
 * The entries of Poetry's `auth.toml` (seen: `[http-basic."<source>"]` with `username` and
 * `password`, which is where `poetry config http-basic.<source>` writes when no keyring is used).
 */
async function readPoetryAuth(
  sources: UserConfigurationSources,
): Promise<Map<string, NamedCredential>> {
  const entries = new Map<string, NamedCredential>();
  const table = await poetryTable(sources, 'auth.toml', 'http-basic');

  for (const name of Object.keys(table ?? {}).slice(0, MAX_NAMED_CREDENTIALS)) {
    const entry = own(table ?? {}, name);
    const username = isTable(entry) ? (stringOf(entry, 'username') ?? '') : '';
    const password = isTable(entry) ? (stringOf(entry, 'password') ?? '') : '';

    if (/^[A-Za-z0-9._-]{1,128}$/u.test(name) && (username !== '' || password !== '')) {
      entries.set(name, { password, username });
    }
  }

  return entries;
}

/**
 * The repositories Poetry knows from the user's own configuration: `POETRY_REPOSITORIES_<NAME>_URL`
 * (seen in Poetry 2.4.3's `Config`: the name lower case, `_` as `-`) and `config.toml`'s
 * `[repositories.<name>] url`. Both are kept, though Poetry reads the file's only when no variable
 * names one: more names can only withhold more.
 */
async function readPoetryRepositories(
  sources: UserConfigurationSources,
): Promise<NamedRepository[]> {
  const repositories: NamedRepository[] = [];

  for (const [key, value] of Object.entries(sources.env)) {
    const name = /^POETRY_REPOSITORIES_([A-Z_]+)_URL$/u.exec(key)?.[1];

    if (name !== undefined && value !== undefined && value.length <= MAX_ADDRESS) {
      repositories.push({ address: value, name: name.toLowerCase().replaceAll('_', '-') });
    }
  }

  const table = await poetryTable(sources, 'config.toml', 'repositories');

  for (const name of Object.keys(table ?? {}).slice(0, MAX_INDEXES)) {
    const entry = own(table ?? {}, name);
    const address = isTable(entry) ? stringOf(entry, 'url') : undefined;

    if (address !== undefined && address.length <= MAX_ADDRESS) {
      repositories.push({ address, name });
    }
  }

  return repositories.slice(0, MAX_INDEXES);
}

/** Poetry's keyring by the user's own choice: the environment, else `config.toml`, else its default. */
async function readPoetryKeyring(sources: UserConfigurationSources): Promise<boolean> {
  const fromEnvironment = sources.env.POETRY_KEYRING_ENABLED;

  // Seen with Poetry 2.4.3: set to anything but `true` (in any case) or `1`, it is off.
  if (fromEnvironment !== undefined) {
    return ['true', '1'].includes(fromEnvironment.toLowerCase());
  }

  const table = await poetryTable(sources, 'config.toml', 'keyring');
  const enabled = table === undefined ? undefined : own(table, 'enabled');

  return typeof enabled === 'boolean' ? enabled : true;
}

/** uv's keyring provider by the user's own choice; anything but the one program uv can run is off. */
function uvKeyring(
  env: Readonly<Record<string, string | undefined>>,
  fromFile: string | undefined,
): KeyringChoice['uv'] {
  return (env.UV_KEYRING_PROVIDER || fromFile) === 'subprocess' ? 'subprocess' : 'disabled';
}

const MAX_NAMED_CREDENTIALS = 1000;

function namedCredentials(env: Readonly<Record<string, string | undefined>>): string[] {
  const names = new Set<string>();

  for (const key of Object.keys(env)) {
    // Poetry 2.4.3 keeps a `.` in a name; uv spells none (`variableName`).
    const match =
      /^(UV_INDEX)_([A-Z0-9_]{1,128})_(?:USERNAME|PASSWORD)$/u.exec(key) ??
      /^(POETRY_HTTP_BASIC)_([A-Z0-9_.]{1,128})_(?:USERNAME|PASSWORD)$/u.exec(key);

    if (match?.[2] && env[key] && names.size < MAX_NAMED_CREDENTIALS) {
      names.add(`${match[1] === 'UV_INDEX' ? 'uv' : 'poetry'}:${match[2]}`);
    }
  }

  return [...names].sort();
}

/**
 * Where pip looks for the user's files, lowest precedence first (seen with `pip config debug`). A
 * `PIP_CONFIG_FILE` or `XDG_CONFIG_HOME` that is not absolute is resolved in whichever folder the
 * host runs in, which can be the workspace's, so a file there is not the user's and is not read.
 */
function pipFiles({ env, home, platform }: UserConfigurationSources): string[] {
  const flavour = platform === 'win32' ? path.win32 : path.posix;
  const join = flavour.join;
  const files: string[] = [];

  if (platform === 'win32') {
    files.push('C:\\ProgramData\\pip\\pip.ini', join(home, 'pip', 'pip.ini'));

    if (env.APPDATA) {
      files.push(join(env.APPDATA, 'pip', 'pip.ini'));
    }
  } else {
    files.push('/etc/xdg/pip/pip.conf', '/etc/pip.conf', join(home, '.pip', 'pip.conf'));

    if (platform === 'darwin') {
      files.push(join(home, 'Library', 'Application Support', 'pip', 'pip.conf'));
    }

    files.push(join(env.XDG_CONFIG_HOME || join(home, '.config'), 'pip', 'pip.conf'));
  }

  // The file `PIP_CONFIG_FILE` names is read last, so it wins over the others.
  if (env.PIP_CONFIG_FILE && env.PIP_CONFIG_FILE !== 'os.devnull') {
    files.push(env.PIP_CONFIG_FILE);
  }

  return files.filter((file) => flavour.isAbsolute(file));
}

async function readPip(
  sources: UserConfigurationSources,
): Promise<{ readonly configuration: UserToolConfiguration }> {
  const { env } = sources;
  let index: UserIndex | undefined;
  let extra: UserIndex[] = [];
  let noIndex = false;
  let file: string | undefined;

  for (const candidate of pipFiles(sources)) {
    const text = await sources.readFile(candidate, MAX_CONFIG_CHARACTERS);

    if (text === undefined || text.length > MAX_CONFIG_CHARACTERS) {
      continue;
    }

    const settings = pipSettings(text);
    const address = settings.get('index-url');
    const extras = settings.get('extra-index-url');

    if (address !== undefined) {
      index = { address: firstWord(address), default: true, origin: 'file' };
      file = candidate;
    }

    if (extras !== undefined) {
      extra = words(extras).map((item) => ({ address: item, default: false, origin: 'file' }));
      file = candidate;
    }

    if (settings.has('no-index')) {
      noIndex = isTrue(settings.get('no-index'));
    }
  }

  // The environment wins over every file, as in pip.
  if (env.PIP_INDEX_URL) {
    index = { address: firstWord(env.PIP_INDEX_URL), default: true, origin: 'environment' };
  }

  if (env.PIP_EXTRA_INDEX_URL) {
    extra = words(env.PIP_EXTRA_INDEX_URL).map((item) => ({
      address: item,
      default: false,
      origin: 'environment',
    }));
  }

  if (env.PIP_NO_INDEX !== undefined) {
    noIndex = isTrue(env.PIP_NO_INDEX);
  }

  const indexes = [...(index ? [index] : []), ...extra].filter(isUsable).slice(0, MAX_INDEXES);

  return {
    configuration: {
      indexes,
      noIndex,
      ...(file !== undefined && indexes.some((entry) => entry.origin === 'file') ? { file } : {}),
    },
  };
}

/**
 * The settings of a `pip.conf` that bear on which index is asked: the `[global]` section, then
 * `[install]`, which pip reads over it for an install. A value can continue on indented lines. Read
 * line by line, so a file takes time that grows with its length.
 */
function pipSettings(text: string): Map<string, string> {
  const sections = new Map<string, Map<string, string>>();
  let section: Map<string, string> | undefined;
  let key: string | undefined;

  for (const raw of text.split(/\r\n|\n|\r/u)) {
    const line = raw.trimEnd();
    const trimmed = line.trim();

    if (trimmed.length === 0 || trimmed.startsWith('#') || trimmed.startsWith(';')) {
      continue;
    }

    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      const name = trimmed.slice(1, -1).trim().toLowerCase();

      section = sections.get(name) ?? new Map<string, string>();
      sections.set(name, section);
      key = undefined;
    } else if (/^\s/u.test(line) && section && key !== undefined) {
      section.set(key, `${section.get(key) ?? ''} ${trimmed}`);
    } else if (section) {
      const separator = firstSeparator(trimmed);

      if (separator !== -1) {
        key = trimmed.slice(0, separator).trim().toLowerCase().replaceAll('_', '-');
        section.set(key, trimmed.slice(separator + 1).trim());
      }
    }
  }

  return new Map([...(sections.get('global') ?? []), ...(sections.get('install') ?? [])]);
}

function firstSeparator(line: string): number {
  const equals = line.indexOf('=');
  const colon = line.indexOf(':');

  return equals === -1 ? colon : colon === -1 ? equals : Math.min(equals, colon);
}

function isTrue(value: string | undefined): boolean {
  return ['1', 'true', 'yes', 'on'].includes((value ?? '').trim().toLowerCase());
}

function words(value: string): string[] {
  return value
    .split(/\s+/u)
    .filter((word) => word.length > 0)
    .slice(0, MAX_INDEXES);
}

function firstWord(value: string): string {
  return words(value)[0] ?? '';
}

function isUsable(index: UserIndex): boolean {
  return index.address.length > 0 && index.address.length <= MAX_ADDRESS;
}

/**
 * The user's own `uv.toml` (read from uv's documentation; only the Linux place was seen). A
 * `UV_CONFIG_FILE` or `XDG_CONFIG_HOME` that is not absolute is resolved in whichever folder the host
 * runs in, which can be the workspace's, so nothing is read by it.
 */
function uvFile({ env, home, platform }: UserConfigurationSources): string | undefined {
  const flavour = platform === 'win32' ? path.win32 : path.posix;
  const file = env.UV_CONFIG_FILE
    ? env.UV_CONFIG_FILE
    : platform === 'win32'
      ? env.APPDATA
        ? path.win32.join(env.APPDATA, 'uv', 'uv.toml')
        : undefined
      : path.posix.join(env.XDG_CONFIG_HOME || path.posix.join(home, '.config'), 'uv', 'uv.toml');

  return file !== undefined && flavour.isAbsolute(file) ? file : undefined;
}

async function readUv(sources: UserConfigurationSources): Promise<{
  readonly configuration: UserToolConfiguration;
  /** `keyring-provider` in the user's own `uv.toml`, as written. */
  readonly keyringProvider?: string;
}> {
  const { env } = sources;
  const location = uvFile(sources);
  const fromFile: UserIndex[] = [];
  let keyringProvider: string | undefined;

  if (location !== undefined && env.UV_NO_CONFIG === undefined) {
    const text = await sources.readFile(location, MAX_CONFIG_CHARACTERS);

    if (text !== undefined) {
      try {
        const root = parseToml(text, MAX_CONFIG_CHARACTERS);

        fromFile.push(...uvFileIndexes(root));
        keyringProvider = stringOf(root, 'keyring-provider');
      } catch {
        // A file that is not TOML names no index; uv itself would refuse to run with it.
      }
    }
  }

  // uv reads the newer variables before the older ones, and all of them before the file.
  const fromEnvironment: UserIndex[] = [
    ...words(env.UV_INDEX ?? '').map((word) => named(word, false)),
    ...words(env.UV_EXTRA_INDEX_URL ?? '').map((address): UserIndex => ({
      address,
      default: false,
      origin: 'environment',
    })),
    ...(env.UV_DEFAULT_INDEX ? [named(firstWord(env.UV_DEFAULT_INDEX), true)] : []),
    ...(env.UV_INDEX_URL
      ? [
          {
            address: firstWord(env.UV_INDEX_URL),
            default: true,
            origin: 'environment',
          } satisfies UserIndex,
        ]
      : []),
  ];
  const indexes = [...fromEnvironment, ...fromFile]
    .filter(isUsable)
    .slice(0, MAX_INDEXES)
    .map((index) => withNamedCredential(index, env));

  return {
    configuration: {
      indexes,
      noIndex: false,
      ...(location !== undefined && fromFile.length > 0 ? { file: location } : {}),
    },
    ...(keyringProvider === undefined ? {} : { keyringProvider }),
  };
}

/**
 * The credential uv reads from the environment for an index by its name: the name in upper case with
 * every other character as `_` (read from uv's documentation, and seen for a plain name).
 */
function withNamedCredential(
  index: UserIndex,
  env: Readonly<Record<string, string | undefined>>,
): UserIndex {
  if (index.name === undefined) {
    return index;
  }

  const key = variableName('uv', index.name);
  const username = env[`UV_INDEX_${key}_USERNAME`] ?? '';
  const password = env[`UV_INDEX_${key}_PASSWORD`] ?? '';

  return username === '' && password === ''
    ? index
    : { ...index, credential: { password, username } };
}

/** `name=address` or an address, as `UV_INDEX` and `UV_DEFAULT_INDEX` write one. */
function named(word: string, isDefault: boolean): UserIndex {
  const equals = word.indexOf('=');
  const name = equals === -1 ? '' : word.slice(0, equals);

  return /^[A-Za-z0-9_-]{1,64}$/u.test(name)
    ? { address: word.slice(equals + 1), default: isDefault, name, origin: 'environment' }
    : { address: word, default: isDefault, origin: 'environment' };
}

function uvFileIndexes(root: Record<string, unknown>): UserIndex[] {
  const result: UserIndex[] = [];
  const list = own(root, 'index');

  for (const entry of Array.isArray(list) ? (list as unknown[]).slice(0, MAX_INDEXES) : []) {
    const address = isTable(entry) ? stringOf(entry, 'url') : undefined;

    if (isTable(entry) && address !== undefined) {
      const name = stringOf(entry, 'name');

      result.push({
        address,
        default: own(entry, 'default') === true,
        origin: 'file',
        ...(name !== undefined && /^[A-Za-z0-9_-]{1,64}$/u.test(name) ? { name } : {}),
      });
    }
  }

  const single = stringOf(root, 'index-url');

  if (single !== undefined) {
    result.push({ address: single, default: true, origin: 'file' });
  }

  const extra = own(root, 'extra-index-url');

  for (const address of Array.isArray(extra) ? (extra as unknown[]).slice(0, MAX_INDEXES) : []) {
    if (typeof address === 'string') {
      result.push({ address, default: false, origin: 'file' });
    }
  }

  return result;
}
