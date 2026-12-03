/**
 * The HTML form of a Simple API page (PEP 503), read for an index that has no JSON form. Only the
 * anchors are read, and of each only `href`, `data-requires-python` and `data-yanked`: nothing else
 * of the page is kept, nothing is rendered, and no address in it is followed. The page is an
 * index's to write, so it is walked once, each attribute is cut to a length, and at most so many
 * anchors are read.
 */
export interface HtmlFile {
  readonly filename: string;
  readonly 'requires-python'?: string;
  /** True, or the reason as text, as the JSON form has it. */
  readonly yanked?: boolean | string;
}

export interface HtmlPage {
  readonly files: HtmlFile[];
  /** The page had more anchors than are read. */
  readonly truncated: boolean;
}

const MAX_ATTRIBUTE = 2048;
const MAX_TAG = 16 * 1024;

const ENTITIES: Readonly<Record<string, string>> = {
  '&amp;': '&',
  '&gt;': '>',
  '&lt;': '<',
  '&quot;': '"',
  '&#34;': '"',
  '&#39;': "'",
  '&#60;': '<',
  '&#62;': '>',
};

function unescape(text: string): string {
  return text.replaceAll(
    /&(?:amp|gt|lt|quot|#34|#39|#60|#62);/gu,
    (entity) => ENTITIES[entity] ?? entity,
  );
}

const isSpace = (code: number): boolean =>
  code === 32 || code === 9 || code === 10 || code === 13 || code === 12;

/** The attributes of one tag, from just after its name to its `>`: names in lower case. */
function attributesOf(tag: string): Map<string, string> {
  const found = new Map<string, string>();
  let at = 0;

  while (at < tag.length) {
    while (at < tag.length && (isSpace(tag.charCodeAt(at)) || tag[at] === '/')) {
      at += 1;
    }

    const start = at;

    while (at < tag.length && !isSpace(tag.charCodeAt(at)) && tag[at] !== '=' && tag[at] !== '/') {
      at += 1;
    }

    const name = tag.slice(start, at).toLowerCase();

    if (name === '') {
      break;
    }

    while (at < tag.length && isSpace(tag.charCodeAt(at))) {
      at += 1;
    }

    let value = '';

    if (tag[at] === '=') {
      at += 1;

      while (at < tag.length && isSpace(tag.charCodeAt(at))) {
        at += 1;
      }

      const quote = tag[at];

      if (quote === '"' || quote === "'") {
        const end = tag.indexOf(quote, at + 1);
        const stop = end === -1 ? tag.length : end;

        value = tag.slice(at + 1, stop);
        at = stop + 1;
      } else {
        const begin = at;

        while (at < tag.length && !isSpace(tag.charCodeAt(at))) {
          at += 1;
        }

        value = tag.slice(begin, at);
      }
    }

    if (!found.has(name) && value.length <= MAX_ATTRIBUTE) {
      found.set(name, unescape(value));
    }
  }

  return found;
}

/**
 * Where a tag that starts at `from` ends, minding quotes, or minus where the search gave up: a tag
 * longer than the limit is not read, and the walk goes on from there, so no character of a page is
 * passed twice however many tags it opens and never closes.
 */
function tagEnd(text: string, from: number): number {
  const limit = Math.min(text.length, from + MAX_TAG);
  let quote = '';

  for (let at = from; at < limit; at += 1) {
    const character = text[at];

    if (quote !== '') {
      if (character === quote) {
        quote = '';
      }
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '>') {
      return at;
    }
  }

  return -limit;
}

/** The file an anchor's address names: its last path segment, without query or fragment. */
function fileNameOf(href: string): string | undefined {
  const cut = href.search(/[?#]/u);
  const path = cut === -1 ? href : href.slice(0, cut);
  const name = path.slice(path.lastIndexOf('/') + 1);

  if (name === '') {
    return undefined;
  }

  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

export function parseSimpleHtml(text: string, maxFiles: number): HtmlPage {
  const files: HtmlFile[] = [];
  let truncated = false;
  let at = 0;

  for (;;) {
    const open = text.indexOf('<', at);

    if (open === -1) {
      break;
    }

    const letter = text[open + 1];
    const after = text.charCodeAt(open + 2);

    // An anchor is `<a` and then a space; `<abbr`, `<article` and the like are not.
    if ((letter !== 'a' && letter !== 'A') || !isSpace(after)) {
      at = open + 1;
      continue;
    }

    const end = tagEnd(text, open + 2);

    if (end < 0) {
      at = -end;
      continue;
    }

    at = end + 1;

    if (files.length >= maxFiles) {
      truncated = true;
      break;
    }

    const attributes = attributesOf(text.slice(open + 2, end));
    const href = attributes.get('href');
    const filename = href === undefined ? undefined : fileNameOf(href);

    if (filename === undefined) {
      continue;
    }

    const requires = attributes.get('data-requires-python');
    const yanked = attributes.get('data-yanked');

    files.push({
      filename,
      ...(requires === undefined ? {} : { 'requires-python': requires }),
      ...(yanked === undefined ? {} : { yanked: yanked === '' ? true : yanked }),
    });
  }

  return { files, truncated };
}
