import { createHash } from 'node:crypto';
import path from 'node:path';

import { isSecureOrLocal } from '../../../../src/family/extension/localHosts';
import { normalizeHostedUrl } from './hostedUrl';

/** Far more than any user's list of repositories needs; a larger file is not read. */
export const MAX_TOKENS_FILE_CHARACTERS = 1024 * 1024;
/** The most entries read; past it the rest are not used, and the file's row says so. */
const MAX_ENTRIES = 1000;
/** Longer than any token a repository issues; a longer value is not one header value. */
const MAX_TOKEN_LENGTH = 4096;
/** pub's own pattern: a value outside it is refused by pub, and here it is not sent either. */
const TOKEN_PATTERN = /^[a-zA-Z0-9._~+/=-]+$/u;
/** An environment variable's name, as a shell writes one. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u;

/** Where pub reads its tokens, or why there is nowhere this view may read them from. */
export type TokensFilePlace =
  | { readonly kind: 'none'; readonly reason: string }
  | { readonly kind: 'path'; readonly path: string };

/**
 * `pub-tokens.json` in the user's Dart configuration folder, as `cli_util`'s `applicationConfigHome`
 * finds it: `%APPDATA%\dart` on Windows, `~/Library/Application Support/dart` on macOS, and
 * `$XDG_CONFIG_HOME/dart` or `~/.config/dart` elsewhere. pub takes `XDG_CONFIG_HOME` as it is, so
 * a relative one would be read from the folder pub runs in, which is the project's: that is never
 * read here, and neither is anything when the folder is not known.
 */
export function tokensFileOf(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
): TokensFilePlace {
  const flavour = platform === 'win32' ? path.win32 : path.posix;
  const at = (folder: string | undefined, ...rest: string[]): TokensFilePlace =>
    folder !== undefined && folder !== '' && flavour.isAbsolute(folder)
      ? { kind: 'path', path: flavour.join(folder, ...rest, 'dart', 'pub-tokens.json') }
      : {
          kind: 'none',
          reason:
            'The folder pub keeps its tokens in is not an absolute path in your environment, so no token is read.',
        };

  if (platform === 'win32') {
    return at(env.APPDATA);
  }

  if (platform === 'darwin') {
    return at(env.HOME, 'Library', 'Application Support');
  }

  if (platform === 'linux' && env.XDG_CONFIG_HOME !== undefined) {
    return at(env.XDG_CONFIG_HOME);
  }

  return at(env.HOME, '.config');
}

/** What the Sources tab may say about the file: never a token, a variable's value or its path. */
export interface TokensFileFacts {
  /** Entries read and kept. */
  readonly entries: number;
  readonly problems: readonly string[];
  /** Entries skipped by pub's rules. */
  readonly skipped: number;
  readonly state: 'missing' | 'notRead' | 'read' | 'unread';
}

/** A variable of the environment itself; `__proto__` and the like are not variables. */
function variable(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined {
  return Object.hasOwn(env, name) ? env[name] : undefined;
}

/** Each usable token's value, for `redact` and the digest only: never a property of anything. */
const usableValues = new WeakMap<RepositoryToken, string>();

interface Entry {
  readonly envName?: string;
  readonly token?: string;
  readonly url: string;
}

/**
 * A token pub-tokens.json holds for one repository. The value is in a private field, so it is in
 * no state, row, message, log, JSON or printed object; it leaves only as the `Authorization` header
 * of a request this object agrees to, and `unusable` says why it never will.
 */
export class RepositoryToken {
  readonly #entryUrl: string;
  readonly #value: string | undefined;
  /** The variable an `env` entry names: the user's own configuration, not a secret. */
  public readonly envName?: string;
  public readonly from: 'env' | 'file';
  /** Why the token is never sent, phrased without it. */
  public readonly unusable?: string;

  public constructor(entry: Entry, env: Readonly<Record<string, string | undefined>>) {
    this.#entryUrl = entry.url;
    this.from = entry.envName === undefined ? 'file' : 'env';

    if (entry.envName !== undefined) {
      this.envName = entry.envName;
    }

    const value = entry.envName === undefined ? entry.token : variable(env, entry.envName);
    const unusable = !isSecureOrLocal(new URL(entry.url))
      ? 'its address is plain http to another machine, so the token is never sent there'
      : value === undefined || value === ''
        ? `${entry.envName ?? 'the variable'} is not set in the environment VS Code was started with`
        : value.length > MAX_TOKEN_LENGTH
          ? `the token is longer than ${MAX_TOKEN_LENGTH.toLocaleString('en-GB')} characters`
          : !TOKEN_PATTERN.test(value)
            ? 'the token has characters pub does not send'
            : undefined;

    this.#value = unusable === undefined ? value : undefined;

    if (this.#value !== undefined) {
      usableValues.set(this, this.#value);
    }

    if (unusable !== undefined) {
      this.unusable = unusable;
    }
  }

  /**
   * The header for a request, or undefined: pub's `canAuthenticate`, run on the request as it is
   * serialised and sent (ASCII lower-cased, a `/` added to each, the request starting with the
   * entry), and only over https or to this machine. Text that is not already its own serialised
   * form is refused, so what is checked is what is sent.
   */
  public authorizationFor(requestUrl: string): string | undefined {
    if (this.#value === undefined) {
      return undefined;
    }

    let sent: URL;

    try {
      sent = new URL(requestUrl);
    } catch {
      return undefined;
    }

    const slashed = (text: string): string =>
      (text.endsWith('/') ? text : `${text}/`).replaceAll(/[A-Z]/gu, (letter) =>
        letter.toLowerCase(),
      );

    return sent.href === requestUrl &&
      isSecureOrLocal(sent) &&
      slashed(sent.href).startsWith(slashed(this.#entryUrl))
      ? `Bearer ${this.#value}`
      : undefined;
  }

  public toJSON(): unknown {
    return { from: this.from, ...(this.envName ? { envName: this.envName } : {}) };
  }

  public toString(): string {
    return '[token]';
  }
}

/**
 * The user's tokens for reading packages, as pub chooses them. `tokenFor` is `findCredential`: the
 * first entry whose normalised address equals the repository's. A repository chooses which address
 * a dependency names, so it can choose an entry only by naming its address exactly.
 */
export class PubCredentials {
  readonly #digest: string;
  /**
   * Whether the whole file was read. pub reads one this view will not (over its size bound), so
   * pub may print a token of it that `redact` never saw.
   */
  readonly #readInFull: boolean;
  /**
   * Every value the file holds or names, usable here or not: pub sends some this view never will
   * (a plain-http address), so `redact` cannot go by what the view sends.
   */
  readonly #secrets: readonly string[];
  readonly #tokens: ReadonlyMap<string, RepositoryToken>;
  public readonly facts: TokensFileFacts;

  public constructor(
    tokens: ReadonlyMap<string, RepositoryToken>,
    facts: TokensFileFacts,
    secrets: readonly string[] = [],
    readInFull = true,
  ) {
    this.#tokens = tokens;
    this.#readInFull = readInFull;
    // Every form of every value, longest first: removing a token that is part of a longer one
    // first would leave the rest of the longer one showing.
    this.#secrets = [
      ...new Set(
        [...secrets, ...[...tokens.values()].flatMap((token) => usableValues.get(token) ?? [])]
          .filter((value) => value.length >= 4)
          .flatMap((value) => [
            value,
            encodeURIComponent(value),
            Buffer.from(value).toString('base64').replaceAll('=', ''),
          ]),
      ),
    ].sort((one, two) => two.length - one.length);
    this.facts = facts;
    this.#digest = createHash('sha256')
      .update(
        JSON.stringify(
          [...tokens].map(([url, token]) => [url, token.from, usableValues.get(token) ?? '']),
        ),
      )
      .digest('hex');
  }

  /** No tokens: the workspace is not trusted (decision 13), or there is no file. */
  public static none(state: TokensFileFacts['state'], problem?: string): PubCredentials {
    return new PubCredentials(new Map(), {
      entries: 0,
      problems: problem === undefined ? [] : [problem],
      skipped: 0,
      state,
    });
  }

  /** No tokens, from a file pub reads but this view could not read in full. */
  public static notReadInFull(problem: string): PubCredentials {
    return new PubCredentials(
      new Map(),
      { entries: 0, problems: [problem], skipped: 0, state: 'unread' },
      [],
      false,
    );
  }

  /** The token for a normalised repository address, when an entry names exactly that address. */
  public tokenFor(url: string): RepositoryToken | undefined {
    return this.#tokens.get(url);
  }

  /** Whether two readings would send the same tokens to the same addresses. */
  public sameAs(other: PubCredentials): boolean {
    return this.#digest === other.#digest;
  }

  /** Text with every token value taken out, for pub's output and any error that may echo one. */
  public redact(text: string): string {
    let result = text;

    for (const form of this.#secrets) {
      result = result.replaceAll(form, '[token]');
    }

    return result;
  }

  /**
   * What pub printed, with every token value taken out; or, when the file could not be read in
   * full, none of it, since pub read the file this view could not and may print a token of it.
   */
  public redactPubOutput(text: string): string {
    if (this.#readInFull || text === '') {
      return this.redact(text);
    }

    return "pub's output is not shown: your pub-tokens.json is too large for this view to read in full, so a token pub printed could not be taken out of it.";
  }

  public toJSON(): unknown {
    return { facts: this.facts };
  }
}

/**
 * Reads `pub-tokens.json` by pub's rules (`authentication/token_store.dart`): `version` 1 or no
 * tokens at all; `hosted` a list; each entry a `url` that `validateAndNormalizeHostedUrl` accepts and
 * exactly one of `token` or `env`, else it is skipped. The first entry for an address wins. A token
 * an `env` entry names is read from `env` now. Nothing in a problem repeats the file's text.
 */
export function parsePubTokens(
  text: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): PubCredentials {
  if (text === undefined) {
    return PubCredentials.none('missing');
  }

  if (text.length > MAX_TOKENS_FILE_CHARACTERS) {
    return PubCredentials.notReadInFull(
      `pub-tokens.json is larger than ${String(MAX_TOKENS_FILE_CHARACTERS / 1024 / 1024)} MB, so no token is read from it.`,
    );
  }

  let value: unknown;

  try {
    value = JSON.parse(text);
  } catch {
    return PubCredentials.none(
      'unread',
      'pub-tokens.json is not JSON, so no token is read from it.',
    );
  }

  const record = (item: unknown): Record<string, unknown> | undefined =>
    typeof item === 'object' && item !== null && !Array.isArray(item)
      ? (item as Record<string, unknown>)
      : undefined;
  const own = (item: Record<string, unknown> | undefined, key: string): unknown =>
    item && Object.hasOwn(item, key) ? item[key] : undefined;
  const file = record(value);

  if (own(file, 'version') !== 1) {
    return PubCredentials.none(
      'unread',
      'pub-tokens.json is not version 1, which is the only one pub reads, so no token is read from it.',
    );
  }

  const hosted = own(file, 'hosted');

  if (!Array.isArray(hosted)) {
    return PubCredentials.none('unread', 'pub-tokens.json has no list of tokens.');
  }

  const tokens = new Map<string, RepositoryToken>();
  let skipped = 0;
  const problems: string[] = [];
  // Every value in the file, or named by it, whatever pub or this view makes of its entry.
  const secrets = hosted.flatMap((item) => {
    const entry = record(item);
    const token = own(entry, 'token');
    const envName = own(entry, 'env');

    return [
      ...(typeof token === 'string' ? [token] : []),
      ...(typeof envName === 'string' ? [variable(env, envName) ?? ''] : []),
    ].filter((value) => value !== '');
  });

  for (const item of hosted.slice(0, MAX_ENTRIES)) {
    const entry = record(item);
    const url = own(entry, 'url');
    const token = own(entry, 'token');
    const envName = own(entry, 'env');
    const normalized = typeof url === 'string' ? normalizeHostedUrl(url) : undefined;
    const valid =
      normalized?.kind === 'url' &&
      (token === undefined) !== (envName === undefined) &&
      (token === undefined || typeof token === 'string') &&
      (envName === undefined || (typeof envName === 'string' && ENV_NAME.test(envName)));

    if (!valid) {
      skipped += 1;
      continue;
    }

    if (!tokens.has(normalized.url)) {
      tokens.set(
        normalized.url,
        new RepositoryToken(
          {
            url: normalized.url,
            ...(typeof envName === 'string' ? { envName } : {}),
            ...(typeof token === 'string' ? { token } : {}),
          },
          env,
        ),
      );
    }
  }

  if (hosted.length > MAX_ENTRIES) {
    problems.push(
      `pub-tokens.json has more than ${String(MAX_ENTRIES)} entries; only the first ${String(MAX_ENTRIES)} are read.`,
    );
  }

  if (skipped > 0) {
    problems.push(
      `${skipped === 1 ? 'One entry' : `${String(skipped)} entries`} of pub-tokens.json ${skipped === 1 ? 'is' : 'are'} skipped, as pub skips ${skipped === 1 ? 'it' : 'them'}: an address pub does not accept, or not exactly one of token and env.`,
    );
  }

  return new PubCredentials(
    tokens,
    { entries: tokens.size, problems, skipped, state: 'read' },
    secrets,
  );
}

export interface TokenReadPorts {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  /** A file's text up to a bound, or undefined when there is none (`readTextUpTo`). */
  readonly readFile: (fsPath: string, maxCharacters: number) => Promise<string | undefined>;
  readonly trusted: boolean;
}

/**
 * The user's tokens, read afresh: none at all in an untrusted workspace (decision 13), where the
 * file is not even opened, and otherwise the file at pub's own place and the variables it names.
 */
export async function readPubCredentials(ports: TokenReadPorts): Promise<PubCredentials> {
  if (!ports.trusted) {
    return PubCredentials.none(
      'notRead',
      'Tokens are read from your pub-tokens.json once the workspace is trusted.',
    );
  }

  const place = tokensFileOf(ports.platform, ports.env);

  if (place.kind === 'none') {
    return PubCredentials.none('unread', place.reason);
  }

  return parsePubTokens(await ports.readFile(place.path, MAX_TOKENS_FILE_CHARACTERS), ports.env);
}
