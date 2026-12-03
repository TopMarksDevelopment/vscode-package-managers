import { createHash } from 'node:crypto';

import type { DartSource } from '../shared/model';
import { normalizeHostedUrl } from './hostedUrl';
import type { Discovery } from './projects';
import type { PubCredentials } from './pubTokens';
import type { DefaultRoute } from './routes';

export interface SourcesInput {
  /** What a repository said of the token sent to it, if it refused it (`PubRepositories`). */
  readonly accessProblem: (url: string) => string | undefined;
  readonly credentials: PubCredentials;
  readonly defaultRoute: DefaultRoute;
  readonly discovery: Discovery;
  readonly trusted: boolean;
}

/** The host of a normalised address, which is all of it a row shows. */
function hostOf(url: string): string | undefined {
  const normalized = normalizeHostedUrl(url);

  return normalized.kind === 'url' ? normalized.host : undefined;
}

/** A row's key: a digest, so the address never reaches the webview, even as a key. */
function keyOf(url: string): string {
  return createHash('sha256').update(url).digest('hex').slice(0, 16);
}

/** The project's URI out of a `declarationKey` (`projectUri\nsection\nname`). */
function projectUriOf(key: string): string {
  return key.split('\n', 1)[0] ?? '';
}

/**
 * The Sources tab, read-only: the default repository and where it came from, each hosted address
 * the projects name (by its host), with the projects that name it and whether one of the user's
 * tokens goes to it, and the token file. A token is said to be set, or to come from a variable by
 * its name; never its value. In an untrusted workspace no token is read, and the rows say so.
 */
export function buildSources(input: SourcesInput): DartSource[] {
  const { credentials, defaultRoute, discovery, trusted } = input;
  const names = new Map(discovery.projects.map((project) => [project.uri, project.name]));
  const named = new Map<string, Set<string>>();
  const asked = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, url: string, projectUri: string): void => {
    const set = map.get(url) ?? new Set<string>();

    set.add(names.get(projectUri) ?? projectUri);
    map.set(url, set);
  };

  for (const [key, source] of discovery.hostedSources) {
    if (source.kind === 'url') {
      add(named, source.url, projectUriOf(key));
    }
  }

  for (const [key, route] of discovery.declarations) {
    add(asked, route.url, projectUriOf(key));
  }

  const defaultUrl = defaultRoute.kind === 'url' ? defaultRoute.url : undefined;
  const tokenPhrase = (url: string): string => {
    if (!trusted) {
      return 'No token is read until the workspace is trusted';
    }

    const problem = input.accessProblem(url);
    const token = credentials.tokenFor(url);

    if (problem !== undefined) {
      return problem.replace(/\.$/u, '');
    }

    if (token === undefined) {
      return 'No token: your pub-tokens.json has none for this address';
    }

    if (token.unusable !== undefined) {
      return `Its entry in your pub-tokens.json is not used: ${token.unusable}`;
    }

    return token.envName === undefined
      ? 'A token from your pub-tokens.json is sent to it'
      : `A token from ${token.envName} is sent to it`;
  };
  const sorted = (set: ReadonlySet<string> | undefined): string[] =>
    [...(set ?? [])].sort((left, right) => left.localeCompare(right));
  const rows: DartSource[] = [];

  rows.push(
    defaultRoute.kind === 'url'
      ? {
          key: 'default',
          kind: 'default',
          name: defaultRoute.host,
          origin:
            defaultRoute.summary.origin === 'pub.dev'
              ? 'Built in, as PUB_HOSTED_URL is not set'
              : 'PUB_HOSTED_URL in the environment VS Code was started with',
          queried: true,
          token: tokenPhrase(defaultRoute.url),
          usedBy: sorted(asked.get(defaultRoute.url)),
        }
      : {
          key: 'default',
          kind: 'default',
          name: 'Address not shown',
          origin: 'PUB_HOSTED_URL in the environment VS Code was started with',
          queried: false,
          reason: defaultRoute.reason,
          usedBy: [],
        },
  );

  const hosted = [...new Set([...named.keys(), ...asked.keys()])]
    .filter((url) => url !== defaultUrl)
    .sort((left, right) => left.localeCompare(right));
  const perHost = new Map<string, number>();

  for (const url of hosted) {
    const host = hostOf(url) ?? 'Address not shown';

    perHost.set(host, (perHost.get(host) ?? 0) + 1);
  }

  for (const url of hosted) {
    const host = hostOf(url) ?? 'Address not shown';
    const queried = asked.has(url);
    const shared = perHost.get(host) ?? 1;

    rows.push({
      key: keyOf(url),
      kind: 'hosted',
      name: host,
      origin: `A hosted: address in a pubspec${shared > 1 ? ` (one of ${String(shared)} addresses on this host)` : ''}`,
      queried,
      ...(queried
        ? {}
        : {
            reason: trusted
              ? 'Not asked: each lock records another address for these packages, and the lock is where pub resolved them'
              : 'Not asked until the workspace is trusted',
          }),
      token: tokenPhrase(url),
      usedBy: sorted(new Set([...(named.get(url) ?? []), ...(asked.get(url) ?? [])])),
    });
  }

  const { facts } = credentials;
  const state: Readonly<Record<typeof facts.state, string>> = {
    missing: 'Not found, so no token is sent anywhere',
    notRead: 'Not read until the workspace is trusted',
    read: `${facts.entries === 1 ? '1 entry' : `${String(facts.entries)} entries`} read`,
    unread: 'No token is read from it',
  };

  rows.push({
    key: 'tokens',
    kind: 'tokens',
    name: 'pub-tokens.json',
    origin: 'Your own Dart configuration folder, where dart pub token add writes',
    queried: facts.state === 'read',
    reason: [
      state[facts.state],
      ...facts.problems.map((problem) => problem.replace(/\.$/u, '')),
    ].join(' · '),
    usedBy: [],
  });

  return rows;
}
