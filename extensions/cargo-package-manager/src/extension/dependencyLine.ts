/** The characters a crate name can have, which also makes it safe in a pattern. */
const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u;

const BOM = String.fromCodePoint(0xfeff);

const TABLE_HEADER = /^\s*\[([^[\]]*)\]\s*(?:#.*)?$/u;

/** `workspace . dependencies` and `workspace.dependencies` are the same table. */
const normalize = (table: string): string =>
  table
    .trim()
    .split('.')
    .map((part) => part.trim())
    .join('.');

/**
 * The zero-based line of a crate's entry in `[workspace.dependencies]`, so a refusal that sends the
 * user to the workspace root can open the file there. It reads lines, not TOML, because it only
 * has to land the cursor: the file was already read as TOML, and a miss opens it at the top. One
 * pass, with nothing that backtracks.
 */
export function findWorkspaceDependencyLine(text: string, key: string): number | undefined {
  if (!NAME.test(key)) {
    return undefined;
  }

  const entry = new RegExp(String.raw`^\s*(?:"${key}"|'${key}'|${key})\s*[=.]`, 'u');
  const lines = (text.startsWith(BOM) ? text.slice(1) : text).split(/\r?\n/u);
  let table = '';

  for (const [index, line] of lines.entries()) {
    const header = TABLE_HEADER.exec(line);

    if (header) {
      table = normalize(header[1] ?? '');

      if (table === `workspace.dependencies.${key}`) {
        return index;
      }

      continue;
    }

    if (table === 'workspace.dependencies' && entry.test(line)) {
      return index;
    }
  }

  return undefined;
}
