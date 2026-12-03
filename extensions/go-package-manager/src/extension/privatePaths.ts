/** A pattern longer than this is not read; real ones are a host and a few elements. */
const MAX_PATTERN = 512;
const MAX_LIST = 8192;

/**
 * Go's `path.Match`: `*` is any run of characters other than `/`, `?` is one such character,
 * `[a-z]` and `[^a-z]` a class and `\` makes the next character literal. A pattern it rejects (an
 * unclosed class, a trailing backslash, a range that is cut short) matches nothing. The scan
 * remembers only the last `*`, so its time is at most the product of the two lengths.
 */
export function pathMatch(pattern: string, name: string): boolean {
  const text = [...name];
  const rules = compile(pattern);

  if (!rules) {
    return false;
  }

  let p = 0;
  let t = 0;
  let starP = -1;
  let starT = 0;

  while (t < text.length) {
    const rule = rules[p];
    const character = text[t] ?? '';

    if (rule?.kind === 'star') {
      starP = p;
      starT = t;
      p++;
    } else if (rule && matchesRule(rule, character)) {
      p++;
      t++;
    } else if (starP !== -1 && text[starT] !== '/') {
      starT++;
      t = starT;
      p = starP + 1;
    } else {
      return false;
    }
  }

  while (rules[p]?.kind === 'star') {
    p++;
  }

  return p === rules.length;
}

/**
 * `GOPRIVATE`, `GONOPROXY` and `GONOSUMDB` are comma-separated patterns over the first elements of a
 * module path (`module.MatchPrefixPatterns`): a pattern with N slashes is matched against the first
 * N+1 elements, so `rsc.io/private` covers `rsc.io/private/quux` and `*.corp.example.com` covers
 * `git.corp.example.com/team/repo`.
 */
export function matchesPatterns(patterns: string, target: string): boolean {
  if (patterns.length > MAX_LIST) {
    // Too long to be anyone's list: read what fits, as a longer one is a hostile or broken value.
    patterns = patterns.slice(0, MAX_LIST);
  }

  for (const raw of patterns.split(',')) {
    const pattern = raw.endsWith('/') ? raw.slice(0, -1) : raw;

    if (pattern === '' || pattern.length > MAX_PATTERN) {
      continue;
    }

    const slashes = [...pattern].filter((character) => character === '/').length;
    const elements = target.split('/');

    if (elements.length > slashes && pathMatch(pattern, elements.slice(0, slashes + 1).join('/'))) {
      return true;
    }
  }

  return false;
}

type Rule =
  | { readonly kind: 'any' }
  | {
      readonly kind: 'class';
      readonly negated: boolean;
      readonly ranges: readonly [string, string][];
    }
  | { readonly kind: 'literal'; readonly character: string }
  | { readonly kind: 'star' };

function matchesRule(rule: Rule, character: string): boolean {
  switch (rule.kind) {
    case 'literal':
      return rule.character === character;
    // `?` and a class are never a `/`, which only a literal `/` in the pattern matches.
    case 'any':
      return character !== '/';
    case 'class':
      return (
        character !== '/' &&
        rule.ranges.some(([low, high]) => character >= low && character <= high) !== rule.negated
      );
    case 'star':
      return false;
  }
}

/** The pattern as rules, or undefined when `path.Match` would call it malformed. */
function compile(pattern: string): Rule[] | undefined {
  const characters = [...pattern];
  const rules: Rule[] = [];
  let index = 0;

  while (index < characters.length) {
    const character = characters[index] ?? '';

    if (character === '*') {
      if (rules.at(-1)?.kind !== 'star') {
        rules.push({ kind: 'star' });
      }

      index++;
    } else if (character === '?') {
      rules.push({ kind: 'any' });
      index++;
    } else if (character === '\\') {
      const next = characters[index + 1];

      if (next === undefined) {
        return undefined;
      }

      rules.push({ character: next, kind: 'literal' });
      index += 2;
    } else if (character === '[') {
      const parsed = compileClass(characters, index + 1);

      if (!parsed) {
        return undefined;
      }

      rules.push(parsed.rule);
      index = parsed.next;
    } else {
      rules.push({ character, kind: 'literal' });
      index++;
    }
  }

  return rules;
}

function compileClass(
  characters: readonly string[],
  start: number,
): { readonly next: number; readonly rule: Rule } | undefined {
  let index = start;
  const negated = characters[index] === '^';
  const ranges: [string, string][] = [];

  if (negated) {
    index++;
  }

  let count = 0;

  for (;;) {
    if (characters[index] === ']' && count > 0) {
      return { next: index + 1, rule: { kind: 'class', negated, ranges } };
    }

    const low = classCharacter(characters, index);

    if (!low) {
      return undefined;
    }

    index = low.next;
    let high = low.character;

    if (characters[index] === '-') {
      const upper = classCharacter(characters, index + 1);

      if (!upper) {
        return undefined;
      }

      high = upper.character;
      index = upper.next;
    }

    ranges.push([low.character, high]);
    count++;
  }
}

function classCharacter(
  characters: readonly string[],
  index: number,
): { readonly character: string; readonly next: number } | undefined {
  const character = characters[index];

  // An unescaped `-` or `]` where a character is wanted is what Go calls a syntax error.
  if (character === undefined || character === '-' || character === ']') {
    return undefined;
  }

  if (character === '\\') {
    const escaped = characters[index + 1];
    return escaped === undefined ? undefined : { character: escaped, next: index + 2 };
  }

  return { character, next: index + 1 };
}
