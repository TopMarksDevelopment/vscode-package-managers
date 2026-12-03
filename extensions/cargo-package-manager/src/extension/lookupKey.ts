/**
 * What a lookup is filed under: the crate's name for crates.io, and the name with the id of the
 * registry for any other. A name cannot hold an `@`, so the first one splits a key. Two registries
 * can hold crates of one name, which are not the same crate.
 */
export function lookupKey(name: string, registryId?: string): string {
  return registryId === undefined ? name : `${name}@${registryId}`;
}

export function splitLookupKey(key: string): { name: string; registryId?: string } {
  const at = key.indexOf('@');

  return at === -1 ? { name: key } : { name: key.slice(0, at), registryId: key.slice(at + 1) };
}
