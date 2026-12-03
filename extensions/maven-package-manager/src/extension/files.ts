/**
 * What discovery and the model builder need from the workspace. Locations are URI strings, which
 * keeps them serializable for the webview and lets tests answer from memory.
 */
export interface WorkspaceFiles {
  /** Relative to its workspace folder, for display. */
  displayPath(location: string): string;
  /** Every `pom.xml` outside the folders never read; at most `max` of them. */
  findPoms(max: number): Promise<string[]>;
  /**
   * Whether a POM may be read because another names it: inside a workspace folder once every link
   * is resolved, and not itself a link. A repository must not make the extension read another part
   * of the disk.
   */
  isReadable(location: string): Promise<boolean>;
  /** `relative` (already checked not to be absolute) from the folder `location` is in, normalised. */
  join(location: string, relative: string): string;
  readText(location: string, maxCharacters: number): Promise<string | undefined>;
}

/**
 * A path a POM writes (`relativePath`, a module), as `/`-separated segments, or undefined when it is
 * absolute: a drive, a root, a share or a scheme. A backslash is taken as a separator, as Maven on
 * Windows takes it.
 */
export function relativeSegments(written: string): string | undefined {
  const path = written.trim().replaceAll('\\', '/');

  if (path.startsWith('/') || /^[A-Za-z]:/u.test(path) || /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(path)) {
    return undefined;
  }

  return path;
}
