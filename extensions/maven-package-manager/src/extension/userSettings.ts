import path from 'node:path';

import { basicAuthorization } from '../../../../src/family/extension/netrc';
import { isSecureOrLocal, LOCAL_HOSTS } from '../../../../src/family/extension/localHosts';
import type { MavenSource, SettingsFileName } from '../shared/model';
import { MAX_POM_CHARACTERS, readXml } from './pomXml';
import type { XmlNode } from './pomXml';
import { CENTRAL_URL, isCentralHost, RemoteRepository } from './repositories';
import type { CredentialUse } from './repositories';

/**
 * The user's own Maven settings: `~/.m2/settings.xml` and the installation's `conf/settings.xml`
 * under `MAVEN_HOME` or `M2_HOME` (an absolute path only), merged as Maven merges them (the user's entries first, an id
 * the user's file has wins). Read are `offline`, the mirrors, the servers, and the repositories of
 * the settings' active profiles; from them comes the list of repositories this view asks, in
 * Maven's order (seen with Maven 3.9.11: a settings repository before Central, each through the
 * mirror Maven would choose for it).
 *
 * The credential rule (M4): a credential goes only to an address these files declare, a mirror or
 * a settings repository, never to a repository a POM declares, whatever its id; only once the
 * workspace is trusted; only over https or to this machine; never on a redirect. A password that is
 * written as it is or as `${env.NAME}` is used; an encrypted one is never decrypted; any other
 * `${…}` is not used, since Maven fills those from properties a repository's `.mvn/maven.config`
 * can set (seen). A settings file a repository names (`-s`) is never read. Nothing is run.
 */

export interface SettingsSources {
  readonly env: NodeJS.ProcessEnv;
  readonly home: string;
  readonly readFile: (location: string, maxCharacters: number) => Promise<string | undefined>;
  /**
   * Whether the workspace is trusted: only then is a credential, or the environment for one
   * (`${env.NAME}`), read. `MAVEN_HOME` and `M2_HOME` are read either way, for where the
   * installation's own settings file is.
   */
  readonly trusted: boolean;
}

export interface MavenSettings {
  /** Why no repository is asked at all (offline, or a settings file that cannot be read). */
  readonly blocked?: string;
  /** The settings files that exist, for Open: kept in the host, never sent to the webview. */
  readonly files: ReadonlyMap<SettingsFileName, string>;
  /** In the order Maven asks them; empty when `blocked`. */
  readonly repositories: readonly RemoteRepository[];
  /** The Sources tab's rows for the settings, phrased: hosts and ids only. */
  readonly sources: readonly MavenSource[];
}

/** More than any real settings file holds; a file with more is not read. */
const MAX_ENTRIES = 200;
/** The most repositories asked for one artifact. */
export const MAX_REPOSITORIES = 20;
const PLAIN_ID = /^[A-Za-z0-9_.-]{1,200}$/u;
const ENV_REFERENCE = /^\$\{env\.([A-Za-z_][A-Za-z0-9_]{0,199})\}$/u;
/** plexus-cipher's test: a `{` and a later `}`, neither escaped, is an encrypted value. */
const ENCRYPTED = /(?<!\\)\{.*(?<!\\)\}/su;
const MAX_VALUE = 1_000;

const FILE_WORDS: Readonly<Record<SettingsFileName, string>> = {
  global: 'Maven’s conf/settings.xml',
  user: 'your ~/.m2/settings.xml',
};

interface Mirror {
  readonly blocked: boolean;
  readonly file: SettingsFileName;
  readonly id: string;
  readonly mirrorOf: string;
  readonly url: string;
}

interface Server {
  readonly configuration: boolean;
  readonly file: SettingsFileName;
  readonly id: string;
  readonly password?: string;
  readonly privateKey: boolean;
  readonly username?: string;
}

interface DeclaredRepository {
  readonly file: SettingsFileName;
  readonly id: string;
  readonly profile: string;
  readonly releases: boolean;
  readonly url: string;
}

interface Profile {
  readonly activeByDefault: boolean;
  readonly conditional: boolean;
  readonly file: SettingsFileName;
  readonly id: string;
  readonly repositories: readonly DeclaredRepository[];
}

interface SettingsFile {
  readonly activeProfiles: readonly string[];
  readonly mirrors: readonly Mirror[];
  readonly name: SettingsFileName;
  readonly offline: boolean;
  readonly profiles: readonly Profile[];
  readonly servers: readonly Server[];
}

class SettingsError extends Error {}

export async function readUserSettings(sources: SettingsSources): Promise<MavenSettings> {
  // Where the installation is, from the user's environment, is read trusted or not: its file is
  // the user's own configuration (the before-trust rule's point 2). Only by an absolute path, since
  // a relative one is resolved from wherever VS Code was started, which can be the repository.
  const named = sources.env.MAVEN_HOME ?? sources.env.M2_HOME;
  const installation = named !== undefined && path.isAbsolute(named) ? named : undefined;
  const locations: [SettingsFileName, string][] = [
    ['user', path.join(sources.home, '.m2', 'settings.xml')],
    ...(installation
      ? [['global', path.join(installation, 'conf', 'settings.xml')] as [SettingsFileName, string]]
      : []),
  ];
  const files = new Map<SettingsFileName, string>();
  const read: SettingsFile[] = [];

  for (const [name, location] of locations) {
    const text = await sources.readFile(location, MAX_POM_CHARACTERS);

    if (text === undefined) {
      continue;
    }

    files.set(name, location);

    try {
      read.push(readSettingsFile(text, name));
    } catch (error) {
      const reason = error instanceof SettingsError ? error.message : 'It could not be read.';

      return blockedBy(
        files,
        name,
        `No repository is asked: ${FILE_WORDS[name]} could not be read, and Maven would not build with it either. ${reason}`,
      );
    }
  }

  const offline = read.find((file) => file.offline);

  if (offline) {
    return blockedBy(
      files,
      offline.name,
      'No repository is asked: your Maven settings say Maven works offline.',
    );
  }

  return route(merge(read), files, sources);
}

function blockedBy(
  files: ReadonlyMap<SettingsFileName, string>,
  file: SettingsFileName,
  reason: string,
): MavenSettings {
  return {
    blocked: reason,
    files,
    repositories: [],
    sources: [
      {
        file,
        key: 'blocked',
        kind: 'blocked',
        location: 'Nothing asked',
        name: 'No repository',
        origin: `From ${FILE_WORDS[file]}`,
        queried: false,
        reason,
      },
    ],
  };
}

/** What Maven merges: the user's entries first, then the installation's whose id is not there. */
function merge(files: readonly SettingsFile[]): SettingsFile {
  const byId = <T extends { readonly id: string }>(lists: readonly (readonly T[])[]): T[] => {
    const seen = new Set<string>();

    return lists.flat().filter((entry) => !seen.has(entry.id) && seen.add(entry.id));
  };

  return {
    activeProfiles: [...new Set(files.flatMap((file) => file.activeProfiles))],
    mirrors: byId(files.map((file) => file.mirrors)),
    name: 'user',
    offline: files.some((file) => file.offline),
    profiles: byId(files.map((file) => file.profiles)),
    servers: byId(files.map((file) => file.servers)),
  };
}

function child(node: XmlNode, name: string): XmlNode | undefined {
  return node.children.find((candidate) => candidate.name === name);
}

function children(node: XmlNode | undefined, list: string, item: string): XmlNode[] {
  const container = node ? child(node, list) : undefined;
  const found = (container?.children ?? []).filter((entry) => entry.name === item);

  if (found.length > MAX_ENTRIES) {
    throw new SettingsError(`It has more than ${String(MAX_ENTRIES)} <${item}> entries.`);
  }

  return found;
}

function text(node: XmlNode, name: string): string | undefined {
  const value = child(node, name)?.text;

  if (value !== undefined && value.length > MAX_VALUE) {
    throw new SettingsError(`A <${name}> is longer than ${String(MAX_VALUE)} characters.`);
  }

  return value;
}

/** Reads one settings file, or throws a `SettingsError` that says why in a sentence. */
function readSettingsFile(source: string, file: SettingsFileName): SettingsFile {
  const parsed = readXml(source, 'settings');

  if (!parsed.ok) {
    throw new SettingsError(parsed.reason);
  }

  const { root } = parsed;

  return {
    activeProfiles: children(root, 'activeProfiles', 'activeProfile').map((node) => node.text),
    mirrors: children(root, 'mirrors', 'mirror').map((node) => ({
      blocked: text(node, 'blocked') === 'true',
      file,
      id: text(node, 'id') ?? 'default',
      mirrorOf: text(node, 'mirrorOf') ?? '',
      url: text(node, 'url') ?? '',
    })),
    name: file,
    offline: text(root, 'offline') === 'true',
    profiles: children(root, 'profiles', 'profile').map((node) => {
      const id = text(node, 'id') ?? 'default';
      const activation = child(node, 'activation');

      return {
        activeByDefault: activation ? text(activation, 'activeByDefault') === 'true' : false,
        conditional: (activation?.children ?? []).some((entry) => entry.name !== 'activeByDefault'),
        file,
        id,
        repositories: children(node, 'repositories', 'repository').map((entry) => {
          const releases = child(entry, 'releases');

          return {
            file,
            id: text(entry, 'id') ?? 'default',
            profile: id,
            releases: releases ? text(releases, 'enabled') !== 'false' : true,
            url: text(entry, 'url') ?? '',
          };
        }),
      };
    }),
    servers: children(root, 'servers', 'server').map((node) => {
      const username = text(node, 'username');
      const password = text(node, 'password');

      return {
        configuration: child(node, 'configuration') !== undefined,
        file,
        id: text(node, 'id') ?? 'default',
        privateKey: child(node, 'privateKey') !== undefined,
        ...(username === undefined ? {} : { username }),
        ...(password === undefined ? {} : { password }),
      };
    }),
  };
}

/** A repository Maven would ask, before its mirror is chosen. */
interface Wanted {
  readonly file?: SettingsFileName;
  readonly id: string;
  readonly origin: string;
  readonly url: string;
}

/**
 * The repositories asked, in Maven's order: each settings repository of an active profile, then
 * Central, each replaced by the mirror Maven chooses for it. Several repositories one mirror stands
 * in for are that one mirror, asked once. Anything that is not asked is a row that says why.
 */
function route(
  settings: SettingsFile,
  files: ReadonlyMap<SettingsFileName, string>,
  sources: SettingsSources,
): MavenSettings {
  const rows: MavenSource[] = [];
  const wanted: Wanted[] = [];
  const explicit = new Set(settings.activeProfiles);
  const anyExplicit = settings.profiles.some((profile) => explicit.has(profile.id));

  // One repository for each id among the active profiles, as Maven keeps them (seen with Maven
  // 3.9.11): the profile declared later in the file wins, in the place of the first.
  const byId = new Map<
    string,
    { readonly origin: string; readonly repository: DeclaredRepository }
  >();

  for (const profile of settings.profiles) {
    const active = explicit.has(profile.id) || (profile.activeByDefault && !anyExplicit);

    for (const repository of profile.repositories) {
      const origin = `Repository of settings profile ${shown(profile.id)}, in ${FILE_WORDS[repository.file]}`;

      if (!active) {
        rows.push(
          notAsked(
            `repository:${String(rows.length)}`,
            repository,
            origin,
            profile.conditional
              ? 'Its profile is turned on by a condition this view does not decide, so it is not asked.'
              : 'Its profile is not active, so it is not asked.',
          ),
        );
        continue;
      }

      const replaced = byId.get(repository.id);

      if (replaced) {
        rows.push(
          notAsked(
            `repository:${String(rows.length)}`,
            replaced.repository,
            replaced.origin,
            'A repository of a later active profile has the same id, and Maven asks that one in its place, so this one is not asked.',
          ),
        );
      }

      byId.set(repository.id, { origin, repository });
    }
  }

  // A settings repository with the id central takes Maven Central's place, as in Maven, even one
  // that serves no releases: Maven then asks nothing for what Central would have served.
  const replacesCentral = byId.has('central');

  for (const { origin, repository } of byId.values()) {
    const placed = repository.id === 'central' ? `${origin}, in place of Maven Central` : origin;

    if (repository.releases) {
      wanted.push({
        file: repository.file,
        id: repository.id,
        origin: placed,
        url: repository.url,
      });
    } else {
      rows.push(
        notAsked(
          `repository:${String(rows.length)}`,
          repository,
          placed,
          'It serves no releases, so it is not asked.',
        ),
      );
    }
  }

  if (!replacesCentral) {
    wanted.push({ id: 'central', origin: 'Maven Central, built into Maven', url: CENTRAL_URL });
  }

  const repositories: RemoteRepository[] = [];
  const byMirror = new Map<string, { readonly index: number; readonly mirrored: string[] }>();

  for (const repository of wanted) {
    const mirror = mirrorFor(repository, settings.mirrors);

    if (mirror) {
      const kept = byMirror.get(mirror.id);

      if (kept) {
        kept.mirrored.push(repository.id);
        continue;
      }

      byMirror.set(mirror.id, { index: rows.length, mirrored: [repository.id] });
      rows.push(
        sourceRow(
          mirror,
          {
            file: mirror.file,
            id: mirror.id,
            key: `mirror:${mirror.id}`,
            origin: `Mirror, in ${FILE_WORDS[mirror.file]}`,
            settings,
            sources,
            url: mirror.url,
          },
          repositories,
        ),
      );
      continue;
    }

    rows.push(
      sourceRow(
        undefined,
        {
          ...(repository.file ? { file: repository.file } : {}),
          id: repository.id,
          key:
            repository.id === 'central' && !repository.file
              ? 'central'
              : `repository:${repository.id}`,
          origin: repository.origin,
          settings,
          sources,
          url: repository.url,
        },
        repositories,
      ),
    );
  }

  // A mirror's row says which repositories it stands in for, once all are known.
  for (const [, { index, mirrored }] of byMirror) {
    const row = rows[index];

    if (row) {
      rows[index] = {
        ...row,
        origin: `Mirror of ${mirrored.map(shown).join(', ')}, in ${row.origin.replace(/^Mirror, in /u, '')}`,
      };
    }
  }

  return repositories.length === 0
    ? {
        blocked:
          'No repository is asked: your Maven settings leave none that can be asked, so Maven would not find a parent, a BOM or a version either.',
        files,
        repositories,
        sources: rows,
      }
    : { files, repositories, sources: rows };
}

function shown(id: string): string {
  return PLAIN_ID.test(id) ? id : 'an id that is not shown';
}

function notAsked(
  key: string,
  entry: { readonly file: SettingsFileName; readonly id: string; readonly url: string },
  origin: string,
  reason: string,
): MavenSource {
  return {
    file: entry.file,
    key,
    kind: 'repository',
    location: hostOf(entry.url) ?? 'Address not shown',
    name: shown(entry.id),
    origin,
    queried: false,
    reason,
  };
}

/** The host of an address that parses with no `${…}` in it; nothing else of it. */
function hostOf(url: string): string | undefined {
  if (url.includes('${')) {
    return undefined;
  }

  try {
    const { host } = new URL(url);

    return host === '' ? undefined : host;
  } catch {
    return undefined;
  }
}

interface SourceInput {
  readonly file?: SettingsFileName;
  readonly id: string;
  readonly key: string;
  readonly origin: string;
  readonly settings: SettingsFile;
  readonly sources: SettingsSources;
  readonly url: string;
}

/**
 * The row of one repository or mirror, and the repository itself when it may be asked: a plain
 * id, an https address (or http to this machine) with no `${…}`, query or fragment, and not a
 * blocked mirror. Its credential is worked out here, once, and kept only inside it.
 */
function sourceRow(
  mirror: Mirror | undefined,
  input: SourceInput,
  repositories: RemoteRepository[],
): MavenSource {
  const isCentral = input.key === 'central';
  const base: Omit<MavenSource, 'queried'> = {
    ...(input.file ? { file: input.file } : {}),
    key: input.key,
    kind: isCentral ? 'central' : mirror ? 'mirror' : 'repository',
    location: hostOf(input.url) ?? 'Address not shown',
    name: shown(input.id),
    origin: input.origin,
  };
  const refuse = (reason: string): MavenSource => ({ ...base, queried: false, reason });

  if (mirror?.blocked) {
    return refuse(
      'It is a blocked mirror: Maven refuses what it stands in for, so nothing is asked.',
    );
  }

  if (!PLAIN_ID.test(input.id)) {
    return refuse(
      'Its id is not letters, digits, dots, hyphens and underscores, so it is not asked.',
    );
  }

  if (input.url.includes('${')) {
    return refuse(
      'Its address uses ${…}, which Maven fills from properties a repository can set in .mvn/maven.config, so it is not asked.',
    );
  }

  let url: URL;

  try {
    url = new URL(input.url);
  } catch {
    return refuse('Its address could not be read, so it is not asked.');
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return refuse('Its address is not http or https, so it is not asked.');
  }

  if (!isSecureOrLocal(url)) {
    return refuse(
      'Its address is plain http to another machine, which Maven blocks by default, so it is not asked.',
    );
  }

  if (url.search !== '' || url.hash !== '') {
    return refuse('Its address has a query or a fragment, so it is not asked.');
  }

  if (repositories.length >= MAX_REPOSITORIES) {
    return refuse(
      `More than ${String(MAX_REPOSITORIES)} repositories would be asked, more than are, so it is not.`,
    );
  }

  // Maven Central never asks for a credential, so Maven never sends one there. That is decided on
  // the host, not the id or kind: the built-in Central, and any settings repository or mirror the
  // user's settings write at Central's own address, whatever it is called.
  const atCentral = isCentralHost(url);
  const { authorization, credential } = atCentral
    ? { authorization: undefined, credential: { kind: 'none' as const } }
    : credentialFor(url, input);
  const configured =
    url.username !== '' || input.settings.servers.some((server) => server.id === input.id);
  const centralServer =
    !atCentral || !configured
      ? undefined
      : isCentral
        ? 'Your settings have a <server> with the id central. Its credential is never sent to Maven Central itself, which never asks for one, so Maven does not send it there either.'
        : 'Its address is Maven Central’s own host. The credential your settings give it is never sent to Maven Central, which never asks for one, so Maven does not send it there either.';
  const clean = new URL(url.href);

  clean.username = '';
  clean.password = '';

  if (!clean.pathname.endsWith('/')) {
    clean.pathname = `${clean.pathname}/`;
  }

  repositories.push(
    new RemoteRepository(clean, authorization, {
      central: isCentral,
      credential,
      id: input.id,
      key: input.key,
    }),
  );

  return {
    ...base,
    ...(credential.kind === 'none' ? {} : { credential: credentialText(credential, input.id) }),
    ...(centralServer === undefined ? {} : { credential: centralServer }),
    queried: true,
    ...(isCentral
      ? {
          reason:
            'Parent POMs, BOMs and version lists are asked here, and Browse searches search.maven.org.',
        }
      : {}),
  };
}

function credentialText(credential: CredentialUse, id: string): string {
  switch (credential.kind) {
    case 'sent':
      return credential.from === 'address'
        ? 'A user name and password written in its address are sent to it, and to nothing else.'
        : `The credential of server ${id} in your settings is sent to it, and to nothing else.`;
    case 'withheld':
      return 'Your settings give it a credential, which is sent only once you trust this workspace.';
    case 'unusable':
      return credential.reason;
    case 'none':
      return '';
  }
}

/**
 * The credential for one address the settings declare: the user name and password in the address
 * (Maven prefers them, seen), else the `<server>` whose id is the repository's or mirror's own. Only
 * in a trusted workspace; before trust a configured credential is `withheld` and nothing is read,
 * the environment included.
 */
function credentialFor(
  url: URL,
  input: SourceInput,
): { readonly authorization?: string; readonly credential: CredentialUse } {
  const fromAddress = url.username !== '';
  const server = input.settings.servers.find((entry) => entry.id === input.id);

  if (!fromAddress && !server) {
    return { credential: { kind: 'none' } };
  }

  if (!input.sources.trusted) {
    return { credential: { kind: 'withheld' } };
  }

  if (fromAddress) {
    let authorization: string | undefined;

    try {
      authorization = basicAuthorization(
        decodeURIComponent(url.username),
        decodeURIComponent(url.password),
      );
    } catch {
      authorization = undefined;
    }

    return authorization === undefined
      ? unusable('The user name and password in its address could not be used, so none is sent.')
      : { authorization, credential: { from: 'address', kind: 'sent' } };
  }

  if (!server) {
    return { credential: { kind: 'none' } };
  }

  if (server.password === undefined) {
    return unusable(
      server.privateKey
        ? `Server ${input.id} in your settings uses a private key, which is not used here, so no credential is sent.`
        : `Server ${input.id} in your settings has no password, so no credential is sent.`,
    );
  }

  const password = valueOf(server.password, input.sources.env, 'password');
  const username = valueOf(server.username ?? '', input.sources.env, 'user name');

  if (!password.ok) {
    return unusable(`${password.reason} No credential is sent to it.`);
  }

  if (!username.ok) {
    return unusable(`${username.reason} No credential is sent to it.`);
  }

  const authorization = basicAuthorization(username.value, password.value);

  return authorization === undefined
    ? unusable(
        `Server ${input.id} in your settings has a user name or password that cannot be sent (empty, too long, or with a colon or a control character in the user name), so none is sent.`,
      )
    : { authorization, credential: { from: 'server', kind: 'sent' } };
}

function unusable(reason: string): { readonly credential: CredentialUse } {
  return { credential: { kind: 'unusable', reason } };
}

/**
 * A user name or password as Maven would read it, under this view's rules: written as it is, or
 * exactly `${env.NAME}` from the user's own environment. An encrypted value is never decrypted, and
 * any other `${…}` is not used.
 */
function valueOf(
  value: string,
  env: NodeJS.ProcessEnv,
  what: 'password' | 'user name',
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly reason: string } {
  const reference = ENV_REFERENCE.exec(value);

  if (reference) {
    const name = reference[1] ?? '';
    const fromEnvironment = env[name];

    return fromEnvironment === undefined || fromEnvironment === ''
      ? { ok: false, reason: `Its ${what} is \${env.${name}}, and that variable is not set here.` }
      : { ok: true, value: fromEnvironment };
  }

  if (value.includes('${')) {
    return {
      ok: false,
      reason: `Its ${what} uses \${…}, which Maven fills from properties a repository can set in .mvn/maven.config; only \${env.NAME} is read here.`,
    };
  }

  if (what === 'password' && ENCRYPTED.test(value)) {
    return {
      ok: false,
      reason:
        'Its password is encrypted, which this view never decrypts. Put the password in an environment variable and write <password>${env.NAME}</password>; Maven reads that too.',
    };
  }

  return { ok: true, value };
}

/**
 * The mirror Maven chooses for a repository (`DefaultMirrorSelector`): the first whose `mirrorOf` is
 * exactly the repository's id, else the first whose pattern matches it (seen: an exact `central`
 * wins over a `*` listed before it).
 */
function mirrorFor(repository: Wanted, mirrors: readonly Mirror[]): Mirror | undefined {
  return (
    mirrors.find((mirror) => mirror.mirrorOf === repository.id) ??
    mirrors.find((mirror) => matchesMirrorOf(mirror.mirrorOf, repository.id, repository.url))
  );
}

/**
 * Maven's `matchPattern`: `*` or the id itself; otherwise each item of a comma-separated list in
 * order, where `!id` excludes the repository and stops, the id itself includes it and stops, and
 * `*`, `external:*` (not this machine, not a file) and `external:http:*` (that, over plain http)
 * include it but let a later `!id` exclude it.
 */
export function matchesMirrorOf(pattern: string, id: string, url: string): boolean {
  if (pattern === '*' || pattern === id) {
    return true;
  }

  const external = isExternal(url);
  let result = false;

  for (const raw of pattern.split(',')) {
    const item = raw.trim();

    if (item.length > 1 && item.startsWith('!')) {
      if (item.slice(1) === id) {
        return false;
      }
    } else if (item === id) {
      return true;
    } else if (item === '*' || (item === 'external:*' && external)) {
      result = true;
    } else if (item === 'external:http:*' && external && /^http:/iu.test(url)) {
      result = true;
    }
  }

  return result;
}

function isExternal(url: string): boolean {
  try {
    const parsed = new URL(url);

    return parsed.protocol !== 'file:' && !LOCAL_HOSTS.has(parsed.hostname);
  } catch {
    return true;
  }
}

/** Whether a `mirrorOf` covers Maven Central, which is `central` at an https address. */
export function mirrorsCentral(mirrorOf: string): boolean {
  return matchesMirrorOf(mirrorOf, 'central', CENTRAL_URL);
}
