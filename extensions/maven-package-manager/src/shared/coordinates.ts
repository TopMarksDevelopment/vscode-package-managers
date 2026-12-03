/**
 * Which coordinates may become part of a request path. A POM can write anything in a coordinate,
 * including `..`, `/`, `?` or an expression that was never expanded, and a path built from such
 * text could ask another place than the one meant. Maven's own rule for an id is
 * `[A-Za-z0-9_\-.]+`; here dots also may not lead, trail or repeat, since each dot of a group is a
 * folder.
 */
const SEGMENTED = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/u;
const VERSION = /^[A-Za-z0-9_+-]+(?:\.[A-Za-z0-9_+-]+)*$/u;
const MAX_LENGTH = 200;

export function isPlainId(value: string): boolean {
  return value.length <= MAX_LENGTH && SEGMENTED.test(value);
}

export function isPlainVersion(value: string): boolean {
  return value.length <= MAX_LENGTH && VERSION.test(value);
}

/** A snapshot is never on Maven Central, and the super POM turns Central's snapshots off. */
export function isSnapshot(version: string): boolean {
  return version.endsWith('SNAPSHOT');
}

/** `[1.0,2.0)`: a range, whose version is chosen by Maven's resolver. */
export function isRange(version: string): boolean {
  return /^[[(]/u.test(version.trim());
}

/**
 * `groupId:artifactId` typed in full, as Browse takes it. A trailing `:version` is ignored, since
 * the versions are what is looked up. Anything that could not become part of a request path is
 * undefined, so no text a user or a message holds ever reaches one.
 */
export function parseCoordinate(
  text: string,
): { readonly artifactId: string; readonly groupId: string } | undefined {
  const parts = text.trim().split(':');
  const [groupId, artifactId] = parts;

  return parts.length >= 2 &&
    parts.length <= 3 &&
    groupId !== undefined &&
    artifactId !== undefined &&
    isPlainId(groupId) &&
    isPlainId(artifactId)
    ? { artifactId, groupId }
    : undefined;
}
