/** pub.dev, as pub writes it once normalised: no path, so no trailing `/`. */
export const PUB_DEV = 'https://pub.dev';

/** Longer than any repository's address needs to be. */
const MAX_URL_LENGTH = 2048;

export type HostedUrl =
  | {
      /** `host` or `host:port`, which is all of an address the view ever shows. */
      readonly host: string;
      readonly kind: 'url';
      /** Normalised as pub normalises it: `https://pub.dev`, `https://corp.example/pub/`. */
      readonly url: string;
    }
  | { readonly kind: 'refused'; readonly reason: string };

/** Characters that Node's and Dart's parsers treat differently, or that no address needs. */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const UNSAFE = /[\s\\\u0000-\u001F\u007F-￿]/u;
/** `%2e`, `%2f` and `%5c` in a path decode to `.`, `/` and `\` in one parser and not the other. */
const ENCODED_SEPARATOR = /%(?:2e|2f|5c)/iu;
const ASCII_HOST = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])$/u;

/**
 * A repository's address, normalised as pub's `validateAndNormalizeHostedUrl` does: http or https,
 * a host, no user name, query or fragment; a path of only `/` dropped and any other path ended in
 * `/`; `pub.dartlang.org` read as `pub.dev`. On top of pub's rules, an address is refused when
 * Node's `URL` and Dart's `Uri` could read it as two places (a backslash, whitespace, a control or
 * non-ASCII character, a host ending in a dot, an encoded `.`, `/` or `\`, a dot or empty segment),
 * so the address checked is the address asked. A reason never repeats the address: it is the
 * repository's or the user's text, and may hold a password.
 */
export function normalizeHostedUrl(text: string): HostedUrl {
  const refuse = (reason: string): HostedUrl => ({ kind: 'refused', reason });

  if (text.length > MAX_URL_LENGTH) {
    return refuse(`the address is longer than ${String(MAX_URL_LENGTH)} characters`);
  }

  if (UNSAFE.test(text)) {
    return refuse('the address holds a space, a backslash, a control or a non-ASCII character');
  }

  const scheme = /^([a-z][a-z0-9+.-]*):\/\//iu.exec(text)?.[1]?.toLowerCase();

  if (scheme !== 'http' && scheme !== 'https') {
    return refuse('the address must start with https:// or http://');
  }

  const rest = text.slice(scheme.length + 3);
  const authority = rest.split(/[/?#]/u, 1)[0] ?? '';

  if (authority.includes('@')) {
    return refuse('the address holds a user name or password, which pub does not accept there');
  }

  if (rest.includes('?')) {
    return refuse('the address has a query, which pub does not accept');
  }

  if (rest.includes('#')) {
    return refuse('the address has a fragment, which pub does not accept');
  }

  let url: URL;

  try {
    url = new URL(text);
  } catch {
    return refuse('the address could not be read');
  }

  const hostname = url.hostname;

  if (!hostname || !ASCII_HOST.test(hostname) || authority.toLowerCase().includes('%')) {
    return refuse('the address has no host this view can read');
  }

  const rawPath = rest.slice(authority.length);
  const segments = rawPath.split('/').slice(1);

  if (
    ENCODED_SEPARATOR.test(rawPath) ||
    segments
      .slice(0, -1)
      .some((segment) => segment === '' || segment === '.' || segment === '..') ||
    segments.at(-1) === '.' ||
    segments.at(-1) === '..'
  ) {
    return refuse('the address has a path this view cannot read as pub would');
  }

  let path = url.pathname === '/' ? '' : url.pathname;

  if (path !== '' && !path.endsWith('/')) {
    path = `${path}/`;
  }

  if (rawPath !== '' && rawPath !== '/' && rawPath !== path && `${rawPath}/` !== path) {
    return refuse('the address has a path this view cannot read as pub would');
  }

  const host = hostname === 'pub.dartlang.org' ? 'pub.dev' : url.host;

  return { host, kind: 'url', url: `${scheme}://${host}${path}` };
}

/** Whether a normalised address is pub.dev itself. */
export function isPubDev(url: string): boolean {
  return url === PUB_DEV;
}
