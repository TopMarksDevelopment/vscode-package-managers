/**
 * A reader for the shape of YAML that `pnpm-lock.yaml` and a Yarn Berry `yarn.lock` are written in:
 * nested mappings by indentation, plain or quoted keys, and scalar values. It is not a YAML parser,
 * and not meant to be one. A lockfile is untrusted input, so it stays a single pass over the lines
 * that builds only the keys asked for, never follows an anchor, a tag or an include, and gives up
 * on what it does not recognise: a line it cannot read is skipped, and a caller that finds no
 * answer falls back to the next source of a version.
 */
export interface YamlNode {
  readonly children: Map<string, YamlNode>;
  /** The scalar after the key, unquoted; absent for a key that opens a mapping. */
  value?: string;
}

export interface ReadOptions {
  /** How many levels of keys to keep; deeper lines are skipped as they are read. */
  readonly depth: number;
  /** The top-level keys to keep; every other top-level key, and what is under it, is skipped. */
  readonly topLevel?: ReadonlySet<string>;
}

interface Frame {
  readonly indent: number;
  /** Absent for a line that is skipped, so what is nested under it is skipped too. */
  readonly node: YamlNode | undefined;
}

export function readIndentedYaml(text: string, options: ReadOptions): YamlNode {
  const root: YamlNode = { children: new Map() };
  const stack: Frame[] = [{ indent: -1, node: root }];

  for (const line of text.split(/\r?\n/u)) {
    const indent = line.length - line.trimStart().length;
    const content = line.trimStart();

    // Blank lines, comments, list items and tab-indented lines say nothing this reader wants.
    if (
      content === '' ||
      content.startsWith('#') ||
      content === '-' ||
      content.startsWith('- ') ||
      line[0] === '\t'
    ) {
      continue;
    }

    const entry = readEntry(content);

    if (!entry) {
      continue;
    }

    while (stack.length > 1 && (stack.at(-1) as Frame).indent >= indent) {
      stack.pop();
    }

    const parent = (stack.at(-1) as Frame).node;
    const level = stack.length;
    const keep =
      parent !== undefined &&
      level <= options.depth &&
      (level > 1 || options.topLevel === undefined || options.topLevel.has(entry.key));
    let node: YamlNode | undefined;

    if (keep) {
      node = parent.children.get(entry.key) ?? { children: new Map() };
      parent.children.set(entry.key, node);

      if (entry.value !== '') {
        node.value = entry.value;
      }
    }

    stack.push({ indent, node });
  }

  return root;
}

/** `key: value`, `key:` or `"quoted key": value`; undefined for a line that is not a mapping entry. */
function readEntry(content: string): { key: string; value: string } | undefined {
  const quote = content[0];

  if (quote === "'" || quote === '"') {
    const closing = closingQuote(content, 0);

    if (closing < 0 || content[closing + 1] !== ':') {
      return undefined;
    }

    return {
      key: unquote(content.slice(0, closing + 1)),
      value: readScalar(content.slice(closing + 2)),
    };
  }

  const separator = /:(?:\s|$)/u.exec(content);

  if (!separator) {
    return undefined;
  }

  return {
    key: content.slice(0, separator.index).trimEnd(),
    value: readScalar(content.slice(separator.index + 1)),
  };
}

function readScalar(rest: string): string {
  const text = rest.trim();
  const quote = text[0];

  if (quote === "'" || quote === '"') {
    const closing = closingQuote(text, 0);
    return closing < 0 ? '' : unquote(text.slice(0, closing + 1));
  }

  // A flow mapping or sequence is kept raw; the callers never look inside one. A comment starts at a
  // `#` after white space; it is found with a pattern of one white space character, because
  // `\s+#.*` takes the square of a long run of it, and a lockfile is the repository's.
  const comment = text.search(/\s#/u);

  return comment < 0 ? text : text.slice(0, comment).trimEnd();
}

/** The index of the quote that closes the one at `start`, or -1. */
function closingQuote(text: string, start: number): number {
  const quote = text[start];

  for (let index = start + 1; index < text.length; index += 1) {
    if (quote === '"' && text[index] === '\\') {
      index += 1;
    } else if (text[index] === quote) {
      if (quote === "'" && text[index + 1] === "'") {
        index += 1;
      } else {
        return index;
      }
    }
  }

  return -1;
}

function unquote(quoted: string): string {
  const inner = quoted.slice(1, -1);

  return quoted[0] === "'" ? inner.replaceAll("''", "'") : inner.replaceAll(/\\(["\\])/gu, '$1');
}
