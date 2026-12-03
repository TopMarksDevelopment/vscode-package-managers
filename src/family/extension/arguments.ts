/**
 * Whether a value that is data, such as a source's name or address, would be taken by a command
 * line parser for an option. `execFile` passes it as one argument and no shell sees it, but the
 * program's own parser still reads a leading hyphen (and, on Windows, a leading slash) as an
 * option, and a repository chooses the names it declares. A value that does is not passed on.
 */
export function readsAsOption(
  value: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const text = value.trimStart();

  return text.startsWith('-') || (platform === 'win32' && text.startsWith('/'));
}
