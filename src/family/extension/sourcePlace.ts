/**
 * What a source row says about where a source is, worked out in the host so that the webview never
 * holds the address. An address is shown as its host and a local source as its folder; user info,
 * path, query and fragment are never shown, because any of them can hold a credential (a password
 * before the host, a token in the path or after a `?`). The source's name tells two sources on one
 * host apart, and the file that declares it shows the rest.
 */

/** `git@host:owner/repo.git`, which is not a URL; the user part may hold a password. */
const SCP_ADDRESS = /^(?:[^@\s/]+@)?([A-Za-z0-9.-]+):(?!\/\/)/u;
/** A folder, not an address: a drive, a UNC share, or a path from the root, the user or here. */
const FOLDER_START = /^(?:[A-Za-z]:[\\/]|\\\\|[/.~])/u;
const MAX_FOLDER = 200;

/** Said in place of a place that cannot be described without risking a credential. */
export const NO_PLACE = 'Address not shown';

/** The host of an address (with its port), or of the scp-like form of a git address if allowed. */
export function hostOfAddress(
  value: string,
  options: { readonly scp?: boolean } = {},
): string | undefined {
  try {
    const { host } = new URL(value);

    if (host !== '') {
      return host;
    }
  } catch {
    // Not a URL: it may still be the scp-like form of a git address.
  }

  return options.scp ? SCP_ADDRESS.exec(value.trim())?.[1]?.toLowerCase() : undefined;
}

/** A local folder as written, unless it is too long to be a place or is not plainly a folder. */
export function folderOf(value: string): string | undefined {
  const folder = value.trim();

  return folder !== '' && folder.length <= MAX_FOLDER ? folder : undefined;
}

/**
 * Where a source is, for a manager that does not know what kind of source it has: the host of an
 * address, else the folder of one that is plainly a path. Anything else, such as an address that
 * does not parse and so cannot be told from a credential, is not described.
 */
export function placeOfSource(value: string): string | undefined {
  const text = value.trim();

  if (FOLDER_START.test(text) && !/^file:/iu.test(text)) {
    return folderOf(text);
  }

  const host = hostOfAddress(text);

  if (host) {
    return host;
  }

  // `file:///C:/feeds` has no host; it names a folder, and its address holds no user info.
  if (/^file:/iu.test(text)) {
    return folderOf(text);
  }

  // A bare relative path such as `feeds/local`, which has neither a scheme nor user info.
  return /[:@?#]/u.test(text) ? undefined : folderOf(text);
}

/**
 * An address with an authority in free text: a scheme, `://`, then anything up to a space or quote.
 * The scheme is at most 32 characters, longer than any real one: with no limit, a long run of
 * letters, dots and hyphens that never reaches a `://` is tried from each of its words to its end,
 * which takes the square of its length, and free text can hold any run a repository wrote.
 */
const ADDRESS_IN_TEXT = /\b(?!file:)[a-z][a-z0-9+.-]{0,31}:\/\/[^\s"'<>`]+/giu;

/**
 * Free text with each address in it replaced by its host. Text that came from a tool or a library
 * (a failed command's output, an error's message) can repeat an address it was given, and the
 * address can hold a credential; this is what such text passes through before a person, an output
 * channel or the webview sees it.
 */
export function maskAddresses(text: string): string {
  return text.replaceAll(ADDRESS_IN_TEXT, (address) => hostOfAddress(address) ?? 'an address');
}

/**
 * What to say of anything that was thrown: an error's message, or what a thrown string or other
 * value says, or `fallback` for a value that says nothing, with each address in it reduced to its
 * host. The one road an error takes to a notification, the webview or a log, so that none of them
 * repeats an address a library or a tool put in its message.
 */
export function toErrorMessage(error: unknown, fallback?: string): string {
  if (error instanceof Error) {
    return maskAddresses(error.message);
  }

  return maskAddresses(
    typeof error === 'string' ? error : (fallback ?? (error === undefined ? '' : String(error))),
  );
}
