import type { HttpClient } from '../../../../src/family/extension/http';
import type { GoSource, ProjectSummary } from '../shared/model';
import { readGoEnvironment, userEnvFile } from './goEnvironment';
import type { EnvironmentSource } from './goEnvironment';
import { ModuleProxy, parseProxyChain } from './moduleProxy';
import type { ProxyChain, Withholding } from './moduleProxy';
import {
  MAX_NETRC_CHARACTERS,
  NO_NETRC,
  netrcFile,
  parseNetrc,
} from '../../../../src/family/extension/netrc';
import type { Netrc } from '../../../../src/family/extension/netrc';
import { matchesPatterns } from './privatePaths';

/** What the Sources tab is built from: names of places and the user's patterns, never a value. */
export interface SourceFacts {
  readonly chain: ProxyChain;
  /** `netrc` (the default), `off`, or `other` for anything Go would run a program for. */
  readonly goauth: 'netrc' | 'off' | 'other';
  /** Where each setting came from: "the environment", "your own Go configuration", "Go’s defaults". */
  readonly origins: Readonly<
    Record<'GOAUTH' | 'GONOPROXY' | 'GONOSUMDB' | 'GOPRIVATE' | 'GOPROXY', string>
  >;
  readonly patterns: {
    readonly noProxy: string;
    readonly noSumdb: string;
    readonly private: string;
  };
  readonly trusted: boolean;
  /** Whether the user's own `go env` file exists, so that Open can show it. */
  readonly userFileExists: boolean;
}

/** Everything the host keeps from reading the user's Go configuration once. */
export interface ProxyAccess {
  readonly facts: SourceFacts;
  readonly proxy: ModuleProxy;
  /** The user's `go env` file, for Open: kept here and never sent to the webview. */
  readonly userEnvFile: string | undefined;
}

export interface OpenOptions extends EnvironmentSource {
  readonly http: HttpClient;
  readonly trusted: boolean;
}

/**
 * Reads the user's Go configuration (the environment, their `go env` file and their `.netrc`, never
 * the repository) and opens the proxy chain it names. A credential is sent only in a trusted
 * workspace and only when `GOAUTH` is `netrc` (its default): any other value is Go running a
 * program or Git, which this view never does, so then no credential is used at all. A proxy Go
 * would send one to and this view does not is marked, so that its 404 is not believed.
 */
export async function openProxyAccess(options: OpenOptions): Promise<ProxyAccess> {
  const environment = await readGoEnvironment(options);
  const auth = environment.get('GOAUTH').trim();
  const goauth = auth === 'netrc' ? 'netrc' : auth === 'off' ? 'off' : 'other';
  const allowed = options.trusted && goauth === 'netrc';
  const file = netrcFile(options.env, options.platform, options.home);
  // Untrusted, the user's own `.netrc` is read only to know which proxies Go would send an entry
  // to, so that their 404 is not believed (GO-1); nothing of it is sent or kept.
  const text =
    goauth === 'netrc' && file !== undefined
      ? await options.readFile(file, MAX_NETRC_CHARACTERS)
      : undefined;
  const read =
    text === undefined || text.length > MAX_NETRC_CHARACTERS ? NO_NETRC : parseNetrc(text);
  const withheld = withholding(goauth, options.trusted, read);
  const chain = parseProxyChain(environment.get('GOPROXY'), {
    netrc: allowed ? read : NO_NETRC,
    userinfo: allowed,
    ...(withheld === undefined ? {} : { withheld }),
  });
  const patterns = {
    noProxy: environment.get('GONOPROXY'),
    noSumdb: environment.get('GONOSUMDB'),
    private: environment.get('GOPRIVATE'),
  };
  const envFile = userEnvFile(options.env, options.platform, options.home);
  const userFileExists =
    envFile !== undefined && (await options.readFile(envFile, 1)) !== undefined;

  return {
    facts: {
      chain,
      goauth,
      origins: {
        GOAUTH: environment.origin('GOAUTH'),
        GONOPROXY: environment.origin('GONOPROXY'),
        GONOSUMDB: environment.origin('GONOSUMDB'),
        GOPRIVATE: environment.origin('GOPRIVATE'),
        GOPROXY: environment.origin('GOPROXY'),
      },
      patterns,
      trusted: options.trusted,
      userFileExists,
    },
    proxy: new ModuleProxy(options.http, {
      chain,
      patterns: { noProxy: patterns.noProxy, private: patterns.private },
      trusted: options.trusted,
    }),
    userEnvFile: userFileExists ? envFile : undefined,
  };
}

/**
 * Why a credential Go would send is not sent by this view, or undefined when every one is. Go uses a
 * user name and password written in a `GOPROXY` entry whatever `GOAUTH` says (the conservative
 * reading), its `.netrc` only with `netrc`, and with a program or Git may give any proxy one.
 */
function withholding(
  goauth: SourceFacts['goauth'],
  trusted: boolean,
  netrc: Netrc,
): Withholding | undefined {
  if (goauth === 'other') {
    return {
      because:
        'since GOAUTH names a program or Git, which Go would run for one and this view never does',
      everyProxy: true,
    };
  }

  if (goauth === 'off') {
    return { because: 'which this view does not send while GOAUTH is off' };
  }

  return trusted
    ? undefined
    : {
        because: 'which is sent only once you trust this workspace',
        netrcHas: (hostPort) => netrc.authorization(hostPort) !== undefined,
      };
}

const MAX_PATTERNS = 100;
const MAX_PATTERN_CHARACTERS = 200;

const THEN: Readonly<Record<string, string>> = {
  ',': 'If it answers 404 or 410, the next is asked.',
  '|': 'If it fails in any way, the next is asked.',
};

/**
 * The rows of the Sources tab: each `GOPROXY` entry in order, then the patterns of `GOPRIVATE`,
 * `GONOPROXY` and `GONOSUMDB` with the modules of the workspace each covers, then one row saying
 * where credentials come from. Names, hosts and the user's own patterns only: an address, a user
 * name, a password and a path never reach the webview.
 */
export function buildSources(facts: SourceFacts, projects: readonly ProjectSummary[]): GoSource[] {
  const rows: GoSource[] = [];
  const fromFile = (variable: keyof SourceFacts['origins']): { userFile?: true } =>
    facts.origins[variable] === 'your own Go configuration' && facts.userFileExists
      ? { userFile: true }
      : {};
  const modules = [...new Set(projects.flatMap((project) => project.packages.map((p) => p.path)))];

  facts.chain.entries.forEach((entry, index) => {
    const origin = `GOPROXY, from ${facts.origins.GOPROXY}`;
    const after =
      entry.kind === 'proxy' && entry.withheld !== undefined
        ? {
            reason: `Asked ${entry.withheld}. So its 404 or 410 is not taken for an answer, and no proxy after it is asked about that module.`,
          }
        : entry.then
          ? { reason: THEN[entry.then] }
          : {};

    switch (entry.kind) {
      case 'proxy':
        rows.push({
          key: `proxy:${String(index)}`,
          kind: 'proxy',
          name: entry.host,
          origin,
          queried: true,
          ...(after.reason ? after : {}),
          ...(entry.credentialFrom ? { credentialFrom: entry.credentialFrom } : {}),
          ...fromFile('GOPROXY'),
        });
        break;
      case 'direct':
        rows.push({
          key: `direct:${String(index)}`,
          kind: 'direct',
          name: 'direct',
          origin,
          queried: false,
          reason:
            'The version control host a module path names. This view never asks it, so a module that only direct could serve is reported as not asked, not as missing.',
          ...fromFile('GOPROXY'),
        });
        break;
      case 'off':
        rows.push({
          key: `off:${String(index)}`,
          kind: 'off',
          name: 'off',
          origin,
          queried: false,
          reason: 'Stops a lookup here: no proxy after it is asked.',
          ...fromFile('GOPROXY'),
        });
        break;
      case 'unusable':
        rows.push({
          key: `unusable:${String(index)}`,
          kind: 'proxy',
          name: 'An entry that is not used',
          origin,
          queried: false,
          reason: `${entry.reason.charAt(0).toUpperCase()}${entry.reason.slice(1)}.`,
          ...fromFile('GOPROXY'),
        });
        break;
    }
  });

  for (const [variable, kind, value, note] of [
    [
      'GOPRIVATE',
      'private',
      facts.patterns.private,
      'Private: no proxy and no advisory database is asked about a module it covers.',
    ],
    [
      'GONOPROXY',
      'noproxy',
      facts.patterns.noProxy,
      'No proxy is asked about a module it covers, nor is the advisory database.',
    ],
    [
      'GONOSUMDB',
      'nosumdb',
      facts.patterns.noSumdb,
      'Go does not check the checksum database for a module it covers; this view does not use that database.',
    ],
  ] as const) {
    const patterns = value
      .split(',')
      .map((pattern) => pattern.trim())
      .filter((pattern) => pattern !== '')
      .slice(0, MAX_PATTERNS);

    patterns.forEach((pattern, index) => {
      const shown =
        pattern.length > MAX_PATTERN_CHARACTERS
          ? `${pattern.slice(0, MAX_PATTERN_CHARACTERS - 1)}…`
          : pattern;
      const covered = modules.filter((path) => matchesPatterns(pattern, path));

      rows.push({
        coverCount: covered.length,
        // All of them: the view says the first few and keeps the rest behind Show all. There are
        // no more than the modules discovery reads.
        covers: covered,
        key: `${kind}:${String(index)}`,
        kind,
        name: shown,
        origin: `${variable}, from ${facts.origins[variable]}`,
        queried: false,
        reason: note,
        ...fromFile(variable),
      });
    });
  }

  rows.push({
    key: 'credentials',
    kind: 'credentials',
    name: 'Credentials',
    origin: `GOAUTH, from ${facts.origins.GOAUTH}`,
    queried: false,
    reason: !facts.trusted
      ? 'None is sent while this workspace is not trusted: the proxies are asked as the public.'
      : facts.goauth === 'netrc'
        ? 'An entry of your .netrc for a proxy’s host and port, or a user name and password written in its GOPROXY entry, is sent to that proxy only, over https or to this machine, and follows no redirect. A program is never run to get one.'
        : facts.goauth === 'off'
          ? 'GOAUTH is off, so no credential is used.'
          : 'GOAUTH names a program or Git, which Go would run to get a credential and this view never does, so none is used.',
    ...fromFile('GOAUTH'),
  });

  return rows;
}
