import { isSecureOrLocal } from '../../../../src/family/extension/localHosts';

/** Longer than any real index address; a longer one is not read. */
const MAX_ADDRESS = 2048;

export type IndexBase = { readonly base: string } | { readonly reason: string };

/**
 * The address lookups are made at, from a registry's `index`, or why it is not asked. Only a sparse
 * index is: a Git index would have to be cloned. The address must be https, or http to this machine;
 * it must hold no user name, password, query or fragment, any of which can be a credential, so such
 * an address is never used and never repeated. The reason names none of it.
 */
export function indexBaseOf(index: string): IndexBase {
  // Whatever a URL parser would quietly repair (a backslash, a space) is refused as written.
  if (index.length > MAX_ADDRESS || index.length === 0 || /[\\\s]/u.test(index)) {
    return { reason: 'Its address cannot be read, so its crates are not looked up.' };
  }

  if (!index.startsWith('sparse+')) {
    return {
      reason:
        'Its index is a Git repository, which this version does not clone, so its crates are not looked up.',
    };
  }

  let url: URL;

  try {
    url = new URL(index.slice('sparse+'.length));
  } catch {
    return { reason: 'Its address cannot be read, so its crates are not looked up.' };
  }

  if (url.username !== '' || url.password !== '') {
    return {
      reason:
        'Its address holds a user name or password, which this version never uses, so its crates are not looked up.',
    };
  }

  if (url.search !== '' || url.hash !== '') {
    return {
      reason:
        'Its address has a query or fragment, which can hold a credential, so its crates are not looked up.',
    };
  }

  if (!isSecureOrLocal(url)) {
    return {
      reason:
        'Its address is not https (or http to this machine), so its crates are not looked up.',
    };
  }

  if (url.host === '') {
    return { reason: 'Its address cannot be read, so its crates are not looked up.' };
  }

  return { base: `${url.origin}${url.pathname.replace(/\/+$/u, '')}` };
}
