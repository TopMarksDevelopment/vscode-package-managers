/**
 * Line-level edits to an `.npmrc`. Only the one key's lines are touched: comments, credentials,
 * ordering and line endings stay exactly as the user wrote them.
 */

/** The largest `.npmrc` the view edits; a real one is a few lines. */
export const MAX_NPMRC_CHARACTERS = 1_000_000;

/**
 * The key a line sets: what stands before its first `=`, without the white space around it, unless
 * the line is blank, a comment, a section heading or starts with `=`. A pattern for it takes the
 * square of the line's length when the line is white space, and the file is the repository's.
 */
function lineKey(line: string): string | undefined {
  const text = line.trimStart();
  const equals = text.indexOf('=');

  return equals < 1 || ';#['.includes(text[0] as string)
    ? undefined
    : text.slice(0, equals).trimEnd();
}

function endOfLine(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

export function hasNpmrcKey(text: string, key: string): boolean {
  return text.split(/\r?\n/u).some((line) => lineKey(line) === key);
}

/** Sets a key, replacing the line that currently wins or appending one when the key is absent. */
export function setNpmrcValue(text: string, key: string, value: string): string {
  const eol = endOfLine(text);
  const lines = text.split(/\r?\n/u);
  const line = `${key}=${value}`;
  const last = lines.map(lineKey).lastIndexOf(key);

  if (last >= 0) {
    lines[last] = line;
    return lines.join(eol);
  }

  const body = text.length === 0 || text.endsWith('\n') ? text : `${text}${eol}`;
  return `${body}${line}${eol}`;
}

/** Removes every line that sets a key. */
export function removeNpmrcKey(text: string, key: string): { removed: boolean; text: string } {
  const eol = endOfLine(text);
  const lines = text.split(/\r?\n/u);
  const kept = lines.filter((line) => lineKey(line) !== key);

  return { removed: kept.length !== lines.length, text: kept.join(eol) };
}
