/** Text that is not a `go.mod` or `go.work`, or is longer than the caller allows, safe to show. */
export class GoReadError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'GoReadError';
  }
}

/** One directive: a line of a file, with the verb of the block it is in or its own first word. */
export interface Statement {
  /** The words after the verb, quotes removed; `[`, `]` and `,` are words of their own. */
  readonly args: readonly string[];
  /** The comment lines directly above it (no blank line between), without their `//`. */
  readonly before: readonly string[];
  readonly line: number;
  /** The end-of-line comment, without its `//`. */
  readonly suffix?: string;
  readonly verb: string;
}

/** More than any real file has: a requirement, a replacement or an exclusion is one each. */
export const MAX_STATEMENTS = 20_000;
const MAX_WORDS = 64;
const MAX_COMMENT_LINES = 200;

type Token = { readonly kind: 'punctuation' | 'word'; readonly text: string };

const PUNCTUATION = new Set(['(', ')', '[', ']', ',']);
/** Go's lexer also stops an identifier at these, and a file that has them is not a go.mod. */
const REFUSED = new Set(['{', '}', '`']);

/**
 * Reads the directives of a `go.mod` or `go.work` as Go's own lexer cuts them (`modfile` in
 * `golang.org/x/mod`): one directive a line or a block opened by `verb (` at the end of its line
 * and closed by a `)` on a line of its own, `//` comments, words that are bare or in double quotes,
 * and `=>` as a word. What Go refuses (C-style block comments, a back-quoted string, a byte-order mark, a
 * control character, an unterminated string or block) is refused. Escapes are limited to `\xNN`
 * and `\uNNNN`, since a path has no use for another. The scan visits each character once, so its
 * time grows with the text.
 */
export function readStatements(text: string): Statement[] {
  const statements: Statement[] = [];
  let block: { readonly line: number; readonly verb: string } | undefined;
  let pending: string[] = [];
  let lineNumber = 0;
  let start = 0;

  while (start <= text.length) {
    const next = text.indexOf('\n', start);
    const end = next === -1 ? text.length : next;
    const raw = text.slice(start, end);

    start = end + 1;
    lineNumber++;

    const { comment, tokens } = tokenize(raw.endsWith('\r') ? raw.slice(0, -1) : raw, lineNumber);

    if (tokens.length === 0) {
      if (comment === undefined) {
        pending = [];
      } else if (pending.length < MAX_COMMENT_LINES) {
        pending.push(comment);
      }

      if (next === -1) {
        break;
      }

      continue;
    }

    const first = tokens[0] as Token;

    if (block) {
      if (first.kind === 'punctuation' && first.text === ')') {
        if (tokens.length !== 1) {
          throw new GoReadError(`line ${String(lineNumber)}: unexpected text after ")"`);
        }

        block = undefined;
      } else {
        statements.push(
          statement(block.verb, tokens, comment, pending, lineNumber, statements.length),
        );
      }
    } else {
      if (first.kind !== 'word') {
        throw new GoReadError(
          `line ${String(lineNumber)}: a directive cannot start with "${first.text}"`,
        );
      }

      const second = tokens[1];

      if (second?.kind === 'punctuation' && second.text === '(') {
        if (tokens.length !== 2) {
          throw new GoReadError(`line ${String(lineNumber)}: "(" must end its line`);
        }

        block = { line: lineNumber, verb: first.text };
      } else {
        statements.push(
          statement(first.text, tokens.slice(1), comment, pending, lineNumber, statements.length),
        );
      }
    }

    pending = [];

    if (next === -1) {
      break;
    }
  }

  if (block) {
    throw new GoReadError(
      `the ${block.verb} block that starts on line ${String(block.line)} is not closed`,
    );
  }

  return statements;
}

function statement(
  verb: string,
  tokens: readonly Token[],
  comment: string | undefined,
  before: readonly string[],
  line: number,
  count: number,
): Statement {
  if (count >= MAX_STATEMENTS) {
    throw new GoReadError(`it has more than ${String(MAX_STATEMENTS)} directives`);
  }

  if (tokens.length > MAX_WORDS) {
    throw new GoReadError(`line ${String(line)}: more than ${String(MAX_WORDS)} words`);
  }

  if (
    tokens.some(
      (token) => token.kind === 'punctuation' && (token.text === '(' || token.text === ')'),
    )
  ) {
    throw new GoReadError(`line ${String(line)}: unexpected parenthesis`);
  }

  return {
    args: tokens.map((token) => token.text),
    before: [...before],
    line,
    verb,
    ...(comment === undefined ? {} : { suffix: comment }),
  };
}

/** One line cut into tokens and the comment that ends it, in one pass. */
function tokenize(
  line: string,
  lineNumber: number,
): { readonly comment?: string; readonly tokens: Token[] } {
  const tokens: Token[] = [];
  let index = 0;

  const fail = (reason: string): never => {
    throw new GoReadError(`line ${String(lineNumber)}: ${reason}`);
  };

  while (index < line.length) {
    const character = line.charAt(index);

    if (character === ' ' || character === '\t' || character === '\r') {
      index++;
    } else if (line.startsWith('//', index)) {
      return { comment: line.slice(index + 2), tokens };
    } else if (line.startsWith('/*', index)) {
      return fail('mod files must use // comments, not block comments');
    } else if (PUNCTUATION.has(character)) {
      tokens.push({ kind: 'punctuation', text: character });
      index++;
    } else if (REFUSED.has(character)) {
      return fail(`unexpected input character ${character}`);
    } else if (character === '"') {
      const quoted = readQuoted(line, index, fail);

      tokens.push({ kind: 'word', text: quoted.text });
      index = quoted.end;
    } else {
      let end = index;

      while (end < line.length) {
        const next = line.charAt(end);

        if (
          next === ' ' ||
          next === '\t' ||
          next === '\r' ||
          PUNCTUATION.has(next) ||
          line.startsWith('//', end)
        ) {
          break;
        }

        if (isUnprintable(line.charCodeAt(end)) || REFUSED.has(next)) {
          return fail('unexpected input character');
        }

        end++;
      }

      tokens.push({ kind: 'word', text: line.slice(index, end) });
      index = end;
    }

    if (tokens.length > MAX_WORDS + 2) {
      return fail(`more than ${String(MAX_WORDS)} words`);
    }
  }

  return { tokens };
}

/** A double-quoted word. Only `\xNN` and `\uNNNN` are decoded, and `\\` and `\"` are refused. */
function readQuoted(
  line: string,
  open: number,
  fail: (reason: string) => never,
): { readonly end: number; readonly text: string } {
  let text = '';
  let index = open + 1;

  while (index < line.length) {
    const character = line.charAt(index);

    if (character === '"') {
      return { end: index + 1, text };
    }

    if (character === '\\') {
      const kind = line.charAt(index + 1);
      const digits = kind === 'x' ? 2 : kind === 'u' ? 4 : 0;
      const code = digits === 0 ? '' : line.slice(index + 2, index + 2 + digits);

      if (digits === 0 || !new RegExp(`^[0-9A-Fa-f]{${String(digits)}}$`, 'u').test(code)) {
        return fail('a string holds an escape this view does not read');
      }

      text += String.fromCharCode(Number.parseInt(code, 16));
      index += 2 + digits;
      continue;
    }

    if (isUnprintable(line.charCodeAt(index))) {
      return fail('unexpected input character in a string');
    }

    text += character;
    index++;
  }

  return fail('a string is not closed');
}

/** Control characters, the byte-order mark and the separators Go does not take in a word. */
function isUnprintable(code: number): boolean {
  return (
    code < 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0xfeff ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0xa0 ||
    code === 0x3000
  );
}
