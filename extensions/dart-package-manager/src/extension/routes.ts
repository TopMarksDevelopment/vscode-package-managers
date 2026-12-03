import type { DefaultRepository } from '../shared/model';
import { isPubDev, normalizeHostedUrl, PUB_DEV } from './hostedUrl';
import type { LockedPackage } from './lock';
import type { Declaration } from './pubspec';

/** The default repository as lookups use it: its address, or why there is none to use. */
export type DefaultRoute =
  | { readonly kind: 'refused'; readonly reason: string; readonly summary: DefaultRepository }
  | {
      readonly host: string;
      readonly kind: 'url';
      readonly summary: DefaultRepository;
      readonly url: string;
    };

/** Where one declaration is looked up: a repository and the name it is asked for, or nowhere. */
export type Route =
  | {
      readonly host: string;
      readonly kind: 'repository';
      /** The name asked of the repository: the declaration's key, as pub asks it. */
      readonly name: string;
      readonly url: string;
    }
  | { readonly kind: 'unchecked'; readonly reason: string };

export interface RouteContext {
  readonly defaultRoute: DefaultRoute;
  readonly trusted: boolean;
}

/**
 * The default repository: `PUB_HOSTED_URL` from the environment the extension host runs in,
 * normalised as pub normalises it, else pub.dev. A value pub would refuse leaves no default at all,
 * never pub.dev: the user said "not pub.dev". Its value is never kept in what is said about it,
 * since it can hold a password.
 */
export function defaultRepositoryOf(
  env: Readonly<Record<string, string | undefined>>,
): DefaultRoute {
  const value = env.PUB_HOSTED_URL;

  if (value === undefined) {
    return {
      host: 'pub.dev',
      kind: 'url',
      summary: { host: 'pub.dev', origin: 'pub.dev' },
      url: PUB_DEV,
    };
  }

  const normalized = normalizeHostedUrl(value);

  if (normalized.kind === 'refused') {
    const reason = `PUB_HOSTED_URL is not an address pub accepts (${normalized.reason}), so the packages of the default repository are not looked up.`;

    return { kind: 'refused', reason, summary: { origin: 'environment', problem: reason } };
  }

  return {
    host: normalized.host,
    kind: 'url',
    summary: { host: normalized.host, origin: 'environment' },
    url: normalized.url,
  };
}

/**
 * Where a declaration is looked up (decision D3 of the Dart design):
 *
 * - git, path and SDK dependencies, and a declaration pub would refuse, are not looked up;
 * - a `hosted:` address is the repository's choice, so it is asked only in a trusted workspace,
 *   unless it is the default repository itself;
 * - in a trusted workspace the lock's address wins, since that is where pub resolved the package;
 *   in an untrusted one a declaration whose lock names another repository is not looked up at all,
 *   because the lock is the repository's as much as the pubspec is, and the name may be private: it
 *   is never sent to the default repository instead;
 * - while `PUB_HOSTED_URL` is set, a declaration that names no repository is never sent to pub.dev
 *   on a lock's word.
 */
export function routeOf(
  declaration: Declaration,
  locked: LockedPackage | undefined,
  context: RouteContext,
): Route {
  const unchecked = (reason: string): Route => ({ kind: 'unchecked', reason });

  switch (declaration.kind) {
    case 'git':
      return unchecked('A git dependency is not looked up.');
    case 'path':
      return unchecked('A path dependency is not looked up.');
    case 'sdk':
      return unchecked(
        `A package of the ${declaration.sdk} SDK moves with the SDK and is not looked up.`,
      );
    case 'invalid':
      return unchecked(declaration.reason);
    case 'hosted':
      break;
  }

  const { name } = declaration;
  const { defaultRoute, trusted } = context;
  const lockUrl =
    locked?.source === 'hosted' && locked.hostedUrl !== undefined
      ? normalizeHostedUrl(locked.hostedUrl)
      : undefined;
  const fromLock = lockUrl?.kind === 'url' ? lockUrl : undefined;
  const isDefault = (url: string): boolean =>
    defaultRoute.kind === 'url' && url === defaultRoute.url;

  if (declaration.hostedUrl !== undefined) {
    const declared = normalizeHostedUrl(declaration.hostedUrl);

    if (declared.kind === 'refused') {
      return unchecked(`Its hosted address is not looked up: ${declared.reason}.`);
    }

    if (!trusted && !isDefault(declared.url)) {
      return unchecked(
        'It names a repository of its own, which is asked only once the workspace is trusted.',
      );
    }

    const chosen = trusted && fromLock ? fromLock : declared;

    return { host: chosen.host, kind: 'repository', name, url: chosen.url };
  }

  if (defaultRoute.kind === 'refused') {
    return unchecked(defaultRoute.reason);
  }

  // A lock that resolved the package from a repository of its own says the name may be private, so
  // before trust it is not looked up at all, rather than asked of the default repository (D3). A
  // lock address that cannot be checked could be such a repository too. pub.dev's names are public,
  // and the default repository is the user's: those are asked, as they would be once trusted.
  if (
    !trusted &&
    locked?.source === 'hosted' &&
    locked.hostedUrl !== undefined &&
    !(fromLock !== undefined && (isDefault(fromLock.url) || isPubDev(fromLock.url)))
  ) {
    return unchecked(
      'pubspec.lock resolved it from a repository of its own, which is asked only once the workspace is trusted. Its name is not sent to the default repository instead.',
    );
  }

  const lockCounts =
    trusted && fromLock !== undefined && !(isPubDev(fromLock.url) && !isPubDev(defaultRoute.url));
  const chosen = lockCounts && fromLock ? fromLock : defaultRoute;

  return { host: chosen.host, kind: 'repository', name, url: chosen.url };
}
