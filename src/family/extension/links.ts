/**
 * Only an `http:` or `https:` address is kept: what a registry or an advisory database calls a link
 * is its to write, and `javascript:` and `data:` are addresses too. The text is kept as written.
 */
export function httpLinkOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) {
    return undefined;
  }

  try {
    const { protocol } = new URL(value.trim());
    return protocol === 'http:' || protocol === 'https:' ? value.trim() : undefined;
  } catch {
    return undefined;
  }
}
