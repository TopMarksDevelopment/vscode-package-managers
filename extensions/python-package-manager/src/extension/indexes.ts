import { createHash } from 'node:crypto';

import {
  ConcurrencyLimiter,
  isAbortError,
  raceAbort,
} from '../../../../src/family/extension/concurrency';
import type { HttpClient } from '../../../../src/family/extension/http';
import { isSecureOrLocal } from '../../../../src/family/extension/localHosts';
import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import type { IndexSource, ProjectSummary } from '../shared/model';
import { isValidPackageName, normalizeName } from '../shared/names';
import type { IndexListing, PyPi } from './pypi';
import { MAX_FILES, NotFoundError, parseSimplePage } from './pypi';
import { parseSimpleHtml } from './simpleHtml';
import { CREDENTIAL_SETTINGS, TrustedHosts } from './ownSettings';
import type { UserConfiguration, UserIndex } from './userConfig';
import { variableName } from './userConfig';
import { compareVersions } from './versions';

/** The key PyPI goes by. Every other index gets one of the book's own, which says nothing of it. */
export const PYPI_KEY = 'pypi';

const PYPI_ADDRESS = 'https://pypi.org/simple/';

/** The JSON form first; the HTML form for an index that has only that. */
const ACCEPT =
  'application/vnd.pypi.simple.v1+json, application/vnd.pypi.simple.v1+html;q=0.2, text/html;q=0.01';

const MAX_ENTRIES = 500;
const MAX_CREDENTIAL = 4096;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export type IndexTool = 'pip' | 'poetry' | 'uv';

const TOOL_NAMES = { pip: 'pip', poetry: 'Poetry', uv: 'uv' } as const;

/** An index as a file or the environment names it. The address is as written and never leaves here. */
export interface IndexDeclaration {
  readonly address: string;
  /** What it is, in words: "Default index", "Extra index", "Supplemental source". */
  readonly kind: string;
  /** Its name, when it has one that is plainly a name. */
  readonly name?: string;
  readonly tool: IndexTool;
}

/** The workspace file that declares an index, which the Sources tab can open. */
export interface WorkspaceOrigin {
  readonly display: string;
  readonly uri: string;
}

/** The key an index is asked by, or why it is not asked. `label` is what to call it in a reason. */
export type DeclaredKey =
  | { readonly key: string; readonly label: string }
  | { readonly label: string; readonly reason: string };

/** What a user's own configuration comes to for one tool: the keys of its indexes, in its order. */
export interface UserRoute {
  /** The index that stands in for PyPI, when the configuration names one. */
  readonly default?: DeclaredKey;
  readonly others: readonly DeclaredKey[];
}

interface Parsed {
  readonly address: string;
  readonly host: string;
  readonly hostname: string;
  readonly password: string;
  /** As `URL` gives it: empty for the protocol's own port. */
  readonly port: string;
  readonly protocol: string;
  readonly username: string;
}

const TRUSTED_HOSTS = CREDENTIAL_SETTINGS.trustedHosts;

const UNTRUSTED =
  'It is declared in a workspace file, which is not read until the workspace is trusted.';

/** An address an index can be asked at, without its user name and password, or why it cannot. */
function parseAddress(text: string): Parsed | { readonly host?: string; readonly reason: string } {
  let url: URL;

  try {
    url = new URL(text.trim());
  } catch {
    return { reason: 'Its address is not one this view can read, or is a folder.' };
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { reason: 'It is a folder or a file, not an index that is asked over the network.' };
  }

  const host = url.host;

  if (url.search !== '' || url.hash !== '') {
    return { host, reason: 'Its address has a query or a fragment, which is not sent.' };
  }

  if (!isSecureOrLocal(url)) {
    return { host, reason: 'Its address is plain http to another machine, which is not asked.' };
  }

  let username: string;
  let password: string;

  try {
    username = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
  } catch {
    username = url.username;
    password = url.password;
  }

  return {
    address: `${url.protocol}//${host}${url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`}`,
    host,
    hostname: url.hostname,
    password,
    port: url.port,
    protocol: url.protocol,
    username,
  };
}

/** Text that can be one part of a Basic credential: no control character, and not too long. */
function isHeaderText(text: string): boolean {
  // eslint-disable-next-line no-control-regex -- control characters are what is refused
  return text.length <= MAX_CREDENTIAL && !/[\u0000-\u001f\u007f]/u.test(text);
}

function basic(username: string, password: string): string | undefined {
  return (username !== '' || password !== '') &&
    isHeaderText(username) &&
    isHeaderText(password) &&
    !username.includes(':')
    ? `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`
    : undefined;
}

/**
 * One index. Its address and its credential are true private fields: nothing that serialises, logs
 * or shows this object can reach either, and the one thing done with them is a request to the
 * index's own page for a package.
 */
class IndexEntry {
  readonly #address: string | undefined;
  readonly #authorization: string | undefined;
  public readonly credentialHeld: boolean;
  /** Where the credential that is sent comes from, when that needs saying. */
  public readonly credentialNote: string | undefined;
  public readonly file: WorkspaceOrigin | undefined;
  public readonly host: string | undefined;
  /** Stands for the address and the credential in a cache's key, and reveals neither. */
  public readonly identity: string;
  public readonly key: string;
  public readonly kind: string;
  public readonly name: string | undefined;
  public readonly origin: string;
  public readonly tool: IndexTool;
  public readonly unaskable: string | undefined;
  public readonly userFile: 'pip' | 'uv' | undefined;
  /**
   * Why the tool would send this index a credential that this view does not, when that is so. Its
   * "no such package" is then no answer: some indexes say that to anyone they do not recognise.
   */
  public readonly withheld: string | undefined;

  public constructor(fields: {
    readonly address?: string;
    readonly authorization?: string;
    readonly credentialHeld: boolean;
    readonly credentialNote?: string;
    readonly file?: WorkspaceOrigin;
    readonly host?: string;
    readonly key: string;
    readonly kind: string;
    readonly name?: string;
    readonly origin: string;
    readonly tool: IndexTool;
    readonly unaskable?: string;
    readonly userFile?: 'pip' | 'uv';
    readonly withheld?: string;
  }) {
    this.#address = fields.address;
    this.#authorization = fields.authorization;
    this.credentialHeld = fields.credentialHeld;
    this.credentialNote = fields.credentialNote;
    this.file = fields.file;
    this.host = fields.host;
    this.identity = createHash('sha256')
      .update(`${fields.address ?? ''}\n${fields.authorization ?? ''}`)
      .digest('hex');
    this.key = fields.key;
    this.kind = fields.kind;
    this.name = fields.name;
    this.origin = fields.origin;
    this.tool = fields.tool;
    this.unaskable = fields.unaskable;
    this.userFile = fields.userFile;
    this.withheld = fields.withheld;
  }

  public get label(): string {
    return this.name ?? this.host ?? 'an index';
  }

  public get sendsCredential(): boolean {
    return this.#authorization !== undefined;
  }

  public sameAddress(address: string): boolean {
    return this.#address === address;
  }

  /**
   * The index's page for one package. With a credential no redirect is followed: where it points is
   * the index's to choose, and the credential is the user's. Every failure names the host and
   * nothing else of the address.
   */
  public async page(name: string, http: HttpClient, signal?: AbortSignal): Promise<IndexListing> {
    const host = this.host ?? 'The index';

    if (this.#address === undefined || this.unaskable !== undefined) {
      throw new Error(`${this.label} is not asked. ${this.unaskable ?? ''}`.trim());
    }

    const authorization = this.#authorization;
    let response;

    try {
      response = await http(`${this.#address}${normalizeName(name)}/`, {
        headers: { accept: ACCEPT, ...(authorization === undefined ? {} : { authorization }) },
        signal,
        ...(authorization === undefined ? {} : { redirect: 'manual' as const }),
      });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }

      // The cause is left behind on purpose: it can hold the address that was asked, and with it
      // a user name and a password.
      // eslint-disable-next-line preserve-caught-error
      throw new Error(`${host} could not be asked: ${toErrorMessage(error)}`);
    }

    if (response.status === 404) {
      // Not a `NotFoundError`: the lookup fails here, so no later index, PyPI least of all, is
      // asked for a name this index may only be keeping from a stranger.
      if (this.withheld !== undefined) {
        throw new Error(
          `${host} says it has no such package, but it was asked without the credential ${this.withheld}, so that is not taken for an answer and no other index is asked.`,
        );
      }

      throw new NotFoundError(name, `on ${host}`);
    }

    if (REDIRECTS.has(response.status)) {
      throw new Error(
        `${host} answered with a redirect, and a credential is never sent on to another address.`,
      );
    }

    if (response.status === 401 || response.status === 403) {
      throw new Error(
        authorization === undefined
          ? `${host} needs a credential, and this view has none it may send there.`
          : `${host} did not accept the credential.`,
      );
    }

    if (response.status !== 200) {
      throw new Error(`${host} answered ${String(response.status)} for ${name}.`);
    }

    try {
      const text = response.text ? await response.text() : undefined;

      if (text === undefined) {
        return parseSimplePage(await response.json(), name);
      }

      if (text.trimStart().startsWith('{')) {
        return parseSimplePage(JSON.parse(text) as unknown, name);
      }

      const page = parseSimpleHtml(text, MAX_FILES);

      // A page with no file is a project with none only when it is plainly a page: anything else
      // that answers 200 (a sign-in form is the usual one) would read as "no versions".
      if (page.files.length === 0 && !/<!doctype html|<html[\s>]/iu.test(text.slice(0, 2048))) {
        throw new Error('not a page');
      }

      const listing = parseSimplePage({ files: page.files }, name);

      return { ...listing, truncated: listing.truncated || page.truncated };
    } catch (error) {
      // A body over the size limit says so; anything else is an answer that is not a page.
      throw error instanceof RangeError
        ? error
        : new Error(`The answer of ${host} for ${name} could not be read as a Simple API page.`);
    }
  }
}

/**
 * Every index a refresh found: PyPI, those the user's own configuration names, and, in a trusted
 * workspace, those the workspace's files name. The book hands out keys; an address is given to it
 * and never given back.
 *
 * A credential is held only in a trusted workspace, and only for an index the user's own
 * configuration declares or one whose host the user's own `trustedIndexHosts` setting lists. A
 * workspace file that names the same address as the user's own configuration reaches the same
 * entry, and so the same credential: the address is the user's own, whoever repeats it. A user name
 * or password written in a workspace file's address is dropped when the address is read.
 *
 * For an index only a workspace file declares, the file chooses the address, so nothing of the
 * user's goes to it on the file's word: not what the environment or Poetry's `auth.toml` holds for
 * its name, and not the `.netrc` entry of its host. The host has to be one the user listed.
 */
export class IndexBook {
  readonly #entries: IndexEntry[] = [];
  /** What was answered for an address that cannot be asked, so one declaration is one row. */
  readonly #refused = new Map<string, DeclaredKey>();
  readonly #named: ReadonlySet<string>;
  readonly #namedValues: UserConfiguration['named'];
  readonly #netrc: UserConfiguration['netrc'];
  readonly #trusted: boolean;
  readonly #trustedHosts: TrustedHosts;
  readonly #user: { readonly pip: UserRoute; readonly uv: UserRoute };
  readonly #userNames = new Map<string, DeclaredKey>();
  /** pip's `no-index` in the user's own configuration. */
  public readonly pipNoIndex: boolean;

  public constructor(options: {
    readonly trusted: boolean;
    /** The hosts the user's own setting lists; a workspace's value never reaches here. */
    readonly trustedHosts?: TrustedHosts;
    readonly user: UserConfiguration;
  }) {
    this.#trusted = options.trusted;
    this.#trustedHosts = options.trustedHosts ?? new TrustedHosts();
    this.#named = new Set(options.user.namedCredentials ?? []);
    this.#namedValues = options.user.named;
    this.#netrc = options.user.netrc;
    this.pipNoIndex = options.user.pip.noIndex;
    this.#user = {
      pip: this.#userRoute('pip', options.user.pip.indexes),
      uv: this.#userRoute('uv', options.user.uv.indexes),
    };
  }

  /** What the user's own configuration of a tool says to ask. Poetry has none. */
  public user(tool: IndexTool): UserRoute {
    return tool === 'poetry' ? { others: [] } : this.#user[tool];
  }

  /**
   * Whether the user's own configuration of either tool puts another index in PyPI's place. A name
   * no project declares has no route of its own, and where the user has replaced PyPI it is not
   * sent to PyPI on a guess.
   */
  public get replacesPyPi(): boolean {
    return [this.#user.pip.default, this.#user.uv.default].some(
      (index) => index !== undefined && !('key' in index && index.key === PYPI_KEY),
    );
  }

  /** The index the user's own uv configuration gives a name, which a dependency can be pinned to. */
  public userNamed(name: string): DeclaredKey | undefined {
    return this.#userNames.get(name);
  }

  /**
   * An index a workspace file names. Nothing of a workspace is read into the book until the
   * workspace is trusted, and nothing in its address is ever a credential.
   */
  public declare(declaration: IndexDeclaration, origin: WorkspaceOrigin): DeclaredKey {
    const label = declaration.name ?? 'an index';

    if (!this.#trusted) {
      return { label, reason: UNTRUSTED };
    }

    return this.#add(declaration, { file: origin, origin: origin.display });
  }

  public page(
    key: string,
    name: string,
    http: HttpClient,
    signal?: AbortSignal,
  ): Promise<IndexListing> {
    const entry = this.#entries.find((candidate) => candidate.key === key);

    return entry
      ? entry.page(name, http, signal)
      : Promise.reject(new Error('That index is no longer configured.'));
  }

  /** What stands for an index in a cache's key; undefined for a key the book did not hand out. */
  public identity(key: string): string | undefined {
    return key === PYPI_KEY
      ? PYPI_KEY
      : this.#entries.find((candidate) => candidate.key === key)?.identity;
  }

  /** The user's own file of a tool that names an index, when one does: the only one Open shows. */
  public hasUserFile(tool: 'pip' | 'uv'): boolean {
    return this.#entries.some((entry) => entry.userFile === tool);
  }

  /** The Sources tab's rows: PyPI, then each index, with which projects ask it. */
  public sources(projects: readonly ProjectSummary[]): IndexSource[] {
    const usedBy = new Map<string, Set<string>>();

    for (const project of projects) {
      for (const reference of project.packages) {
        if (reference.source !== 'index' || reference.skippedReason !== undefined) {
          continue;
        }

        for (const key of reference.route === undefined
          ? [PYPI_KEY]
          : reference.route.split(/[>,]/u)) {
          usedBy.set(key, (usedBy.get(key) ?? new Set<string>()).add(project.name));
        }
      }
    }

    const users = (key: string): string[] => [...(usedBy.get(key) ?? [])].sort();

    return [
      {
        credentialSet: false,
        key: PYPI_KEY,
        kind: 'The default index',
        name: 'PyPI',
        origin: 'Built in',
        place: 'pypi.org',
        queried: true,
        usedBy: users(PYPI_KEY),
      },
      ...this.#entries.map((entry): IndexSource => {
        const reason =
          entry.unaskable ??
          (entry.credentialHeld && !entry.sendsCredential
            ? this.#trusted
              ? 'Its credential cannot be sent as one header, so it is asked without one.'
              : 'No credential is sent to it until the workspace is trusted.'
            : entry.withheld === undefined
              ? entry.credentialNote
              : `It is asked without the credential ${entry.withheld}.`);

        return {
          credentialSet: entry.sendsCredential,
          key: entry.key,
          kind: entry.kind,
          name: entry.label,
          origin: entry.origin,
          queried: entry.unaskable === undefined,
          tool: TOOL_NAMES[entry.tool],
          usedBy: users(entry.key),
          ...(entry.file === undefined ? {} : { file: { uri: entry.file.uri } }),
          ...(entry.host === undefined ? {} : { place: entry.host }),
          ...(reason === undefined ? {} : { reason }),
          ...(entry.userFile === undefined ? {} : { userFile: entry.userFile }),
        };
      }),
    ];
  }

  #userRoute(tool: 'pip' | 'uv', indexes: readonly UserIndex[]): UserRoute {
    let chosen: DeclaredKey | undefined;
    const others: DeclaredKey[] = [];

    for (const index of indexes) {
      const declared = this.#add(
        {
          address: index.address,
          kind: index.default ? 'Default index' : 'Extra index',
          tool,
          ...(index.name === undefined ? {} : { name: index.name }),
        },
        {
          credential: index.credential,
          origin:
            index.origin === 'environment'
              ? 'the environment'
              : `your own ${TOOL_NAMES[tool]} configuration`,
          ...(index.origin === 'file' ? { userFile: tool } : {}),
        },
      );

      if (index.name !== undefined && tool === 'uv' && !this.#userNames.has(index.name)) {
        this.#userNames.set(index.name, declared);
      }

      if (index.default) {
        chosen ??= declared;
      } else {
        others.push(declared);
      }
    }

    return { others, ...(chosen === undefined ? {} : { default: chosen }) };
  }

  #add(declaration: IndexDeclaration, from: AddedFrom): DeclaredKey {
    const parsed = parseAddress(declaration.address);
    const label = declaration.name ?? ('host' in parsed ? parsed.host : undefined) ?? 'an index';
    const own = from.file === undefined;

    if ('address' in parsed) {
      if (parsed.address === PYPI_ADDRESS) {
        return { key: PYPI_KEY, label: 'PyPI' };
      }

      const known = this.#entries.find((entry) => entry.sameAddress(parsed.address));

      // A workspace file that repeats an address gets the entry there is, with one exception: an
      // entry a workspace file made with no name (a lock's, say) knew of no credential, and a
      // later declaration that names the index may. Without this the entry would be asked as if
      // the tool sent it nothing, and its "no such package" would be taken for an answer.
      if (
        known &&
        !(known.file !== undefined && !own && this.#outcomeMatters(known, declaration, parsed))
      ) {
        return { key: known.key, label: known.label };
      }

      if (known) {
        const replacement = this.#entry(declaration, from, parsed, known.key);

        this.#entries[this.#entries.indexOf(known)] = replacement;
        return { key: replacement.key, label: replacement.label };
      }
    }

    if (this.#entries.length >= MAX_ENTRIES) {
      return { label, reason: 'More indexes are declared than this view reads.' };
    }

    const key = `i${String(this.#entries.length + 1)}`;

    if (!('address' in parsed)) {
      const said = `${from.origin}\n${declaration.address}`;
      const before = this.#refused.get(said);

      if (before) {
        return before;
      }

      this.#refused.set(said, { label, reason: parsed.reason });
      this.#entries.push(
        new IndexEntry({
          ...displayOf(declaration, from, key),
          credentialHeld: false,
          unaskable: parsed.reason,
          ...(parsed.host === undefined ? {} : { host: parsed.host }),
        }),
      );

      return { label, reason: parsed.reason };
    }

    this.#entries.push(this.#entry(declaration, from, parsed, key));

    return { key, label };
  }

  /** Whether a later declaration of an address would say more of its credential than the entry does. */
  #outcomeMatters(known: IndexEntry, declaration: IndexDeclaration, parsed: Parsed): boolean {
    if (known.sendsCredential || known.withheld !== undefined) {
      return false;
    }

    const outcome = this.#workspaceCredential(declaration, parsed);

    return outcome.authorization !== undefined || outcome.withheld !== undefined;
  }

  #entry(declaration: IndexDeclaration, from: AddedFrom, parsed: Parsed, key: string): IndexEntry {
    const credential =
      from.file === undefined
        ? this.#ownCredential(parsed, from.credential)
        : this.#workspaceCredential(declaration, parsed);

    return new IndexEntry({
      ...displayOf(declaration, from, key),
      address: parsed.address,
      credentialHeld: credential.held,
      host: parsed.host,
      ...(credential.authorization === undefined
        ? {}
        : { authorization: credential.authorization }),
      ...(credential.note === undefined ? {} : { credentialNote: credential.note }),
      ...(credential.withheld === undefined ? {} : { withheld: credential.withheld }),
    });
  }

  /**
   * The credential of an index the user's own configuration declares: the one written in its
   * address, else the one the environment gives its name, else the `.netrc` entry of its host when
   * the user has switched `.netrc` on. Sent only in a trusted workspace.
   */
  #ownCredential(parsed: Parsed, named: UserIndex['credential']): CredentialOutcome {
    const username = parsed.username || (named?.username ?? '');
    const password = parsed.password || (named?.password ?? '');
    const written = username !== '' || password !== '';
    const fromNetrc = written ? undefined : this.#netrc?.authorization(parsed.hostname);
    const offered = written ? basic(username, password) : fromNetrc;
    const held = written || fromNetrc !== undefined;
    const authorization = this.#trusted ? offered : undefined;

    return {
      held,
      ...(authorization === undefined ? {} : { authorization }),
      ...(authorization !== undefined && fromNetrc !== undefined
        ? { note: `The credential is the entry of your .netrc for ${parsed.hostname}.` }
        : {}),
      // Where the tool itself would authenticate and this view does not.
      ...(held && authorization === undefined
        ? {
            withheld: this.#trusted
              ? 'that cannot be sent as one header'
              : 'that is not sent until the workspace is trusted',
          }
        : {}),
    };
  }

  /**
   * The credential of an index only a workspace file declares. The file chooses the address, so the
   * user's own credential for its name (the environment's, or Poetry's `auth.toml`) or for its host
   * (`.netrc`) is sent only when the user's own setting lists that host. Whatever the file wrote
   * into the address is never used. Where the tool would authenticate and this view does not, the
   * reason is kept, so the index's "no such package" is not taken for an answer.
   */
  #workspaceCredential(declaration: IndexDeclaration, parsed: Parsed): CredentialOutcome {
    const { name, tool } = declaration;
    const listed = this.#trusted && this.#trustedHosts.has(parsed);
    const named =
      name === undefined || tool === 'pip' ? undefined : this.#namedValues?.of(tool, name);
    const fromNetrc = this.#netrc?.authorization(parsed.hostname);

    if (listed && named !== undefined) {
      const authorization = basic(named.username, named.password);

      return authorization === undefined
        ? { held: true, withheld: 'that cannot be sent as one header' }
        : {
            authorization,
            held: true,
            note: `Its host is in ${TRUSTED_HOSTS}, so the credential your own configuration holds for the name ${name ?? ''} is sent to it.`,
          };
    }

    if (listed && fromNetrc !== undefined) {
      return {
        authorization: fromNetrc,
        held: true,
        note: `Its host is in ${TRUSTED_HOSTS}, so the entry of your .netrc for ${parsed.hostname} is sent to it.`,
      };
    }

    const only = `only to an index your own configuration declares, or one whose host is in ${TRUSTED_HOSTS}`;
    const withheld =
      parsed.username !== '' || parsed.password !== ''
        ? 'a workspace file wrote into its address, which is never used'
        : name !== undefined &&
            tool !== 'pip' &&
            this.#named.has(`${tool}:${variableName(tool, name)}`)
          ? `your own configuration holds for the name ${name}, which is sent ${only}`
          : fromNetrc !== undefined
            ? `your .netrc holds for ${parsed.hostname}, which is sent ${only}`
            : undefined;

    return { held: false, ...(withheld === undefined ? {} : { withheld }) };
  }
}

/** What the book knows of an index's credential: whether one exists, and what is done with it. */
interface CredentialOutcome {
  readonly authorization?: string;
  readonly held: boolean;
  readonly note?: string;
  readonly withheld?: string;
}

interface AddedFrom {
  /** Only the user's own configuration has one: a workspace's is never passed in. */
  readonly credential?: UserIndex['credential'];
  readonly file?: WorkspaceOrigin;
  readonly origin: string;
  readonly userFile?: 'pip' | 'uv';
}

function displayOf(
  declaration: IndexDeclaration,
  from: AddedFrom,
  key: string,
): {
  readonly file?: WorkspaceOrigin;
  readonly key: string;
  readonly kind: string;
  readonly name?: string;
  readonly origin: string;
  readonly tool: IndexTool;
  readonly userFile?: 'pip' | 'uv';
} {
  return {
    key,
    kind: declaration.kind,
    origin: from.origin,
    tool: declaration.tool,
    ...(declaration.name === undefined ? {} : { name: declaration.name }),
    ...(from.file === undefined ? {} : { file: from.file }),
    ...(from.userFile === undefined ? {} : { userFile: from.userFile }),
  };
}

/** A route as a dependency carries it: stages of keys, `>` between stages and `,` within one. */
export function encodeRoute(stages: readonly (readonly string[])[]): string {
  return stages.map((stage) => stage.join(',')).join('>');
}

export function decodeRoute(route: string): string[][] {
  return route.split('>').map((stage) => stage.split(','));
}

/**
 * Asks the indexes of a route as the tools do: the indexes of one stage together, their versions
 * merged with the first to list a version speaking for it, and the next stage only when no index of
 * this one has the package. An index that fails is a failure of the whole lookup, never a package
 * that is missing or a version that does not exist.
 */
export async function askRoute(
  stages: readonly (readonly string[])[],
  name: string,
  ask: (key: string) => Promise<IndexListing>,
): Promise<IndexListing> {
  for (const stage of stages) {
    const answers = await Promise.all(
      stage.map((key) =>
        ask(key).catch((error: unknown) => {
          if (error instanceof NotFoundError) {
            return undefined;
          }

          throw error;
        }),
      ),
    );
    const found = answers.filter((answer) => answer !== undefined);

    if (found.length === 1 && found[0]) {
      return found[0];
    }

    if (found.length > 1) {
      const versions = new Map<string, IndexListing['versions'][number]>();

      for (const listing of found) {
        for (const version of listing.versions) {
          if (!versions.has(version.version)) {
            versions.set(version.version, version);
          }
        }
      }

      const order = found.flatMap((listing) => listing.versions.map((entry) => entry.version));

      return {
        truncated: found.some((listing) => listing.truncated),
        versions: sortNewestFirst([...new Set(order)]).flatMap((version) => {
          const entry = versions.get(version);

          return entry ? [entry] : [];
        }),
      };
    }
  }

  throw new NotFoundError(name, 'on the indexes this project asks');
}

function sortNewestFirst(versions: string[]): string[] {
  return versions.sort((left, right) => compareVersions(right, left));
}

/** A route as `encodeRoute` writes it: keys of the book, and nothing else. */
const ROUTE = /^(?:pypi|i\d{1,4})(?:[>,](?:pypi|i\d{1,4})){0,63}$/u;

/** The most requests to the indexes other than PyPI at once, as PyPI's own client keeps to. */
const MAX_PARALLEL_INDEX_REQUESTS = 10;

/**
 * What the indexes said, kept from one refresh to the next until Refresh. PyPI is asked through its
 * own client, which sends no credential; another index through the book of the refresh that is
 * current, which holds its address and, for an index of the user's own, its credential. An answer is
 * filed under what stands for the index, so a change of address or credential asks again, and a
 * failure is not kept.
 */
export class IndexLookups {
  readonly #answers = new Map<string, Promise<IndexListing>>();
  readonly #http: HttpClient;
  readonly #limiter = new ConcurrencyLimiter(MAX_PARALLEL_INDEX_REQUESTS);
  readonly #pypi: Pick<PyPi, 'versions'>;

  public constructor(http: HttpClient, pypi: Pick<PyPi, 'versions'>) {
    this.#http = http;
    this.#pypi = pypi;
  }

  /** Every version the indexes of a lookup key list for its package (`name` or `name@route`). */
  public versions(
    book: IndexBook | undefined,
    key: string,
    signal?: AbortSignal,
  ): Promise<IndexListing> {
    const at = key.indexOf('@');
    const id = at === -1 ? key : key.slice(0, at);

    // A key is made by the host from a name it read and keys it handed out. It is checked all the
    // same, here where it becomes requests: a name that is not one, or a route that is not keys,
    // asks nothing.
    if (!isValidPackageName(id) || (at !== -1 && !ROUTE.test(key.slice(at + 1)))) {
      return Promise.reject(new Error('That is not a lookup this view makes.'));
    }

    if (at === -1) {
      return this.#pypi.versions(id, signal);
    }

    if (!book) {
      return Promise.reject(new Error('The indexes are still being read.'));
    }

    return askRoute(decodeRoute(key.slice(at + 1)), id, (index) => {
      if (index === PYPI_KEY) {
        return this.#pypi.versions(id, signal);
      }

      const filed = `${book.identity(index) ?? index}\n${id}`;
      let answer = this.#answers.get(filed);

      if (!answer) {
        const asked = this.#limiter.run(() => book.page(index, id, this.#http));

        asked.catch(() => {
          if (this.#answers.get(filed) === asked) {
            this.#answers.delete(filed);
          }
        });
        this.#answers.set(filed, asked);
        answer = asked;
      }

      return raceAbort(answer, signal);
    });
  }

  /** Refresh: every answer is forgotten, so the next lookup asks again. */
  public expire(): void {
    this.#answers.clear();
  }
}
