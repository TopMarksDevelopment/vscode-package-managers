/**
 * Whether a pattern covers a name, `*` standing for any run of characters and every other character
 * for itself. It is not built into a regular expression: a repository chooses its patterns, and
 * `a*a*a*a*b` as one backtracks for as long as the name is long to the power of the stars. This
 * remembers only the last star, so it takes at most the product of the two lengths.
 */
export function globMatches(pattern: string, name: string): boolean {
  let at = 0;
  let from = 0;
  let star = -1;
  let resume = 0;

  while (at < name.length) {
    if (from < pattern.length && pattern[from] === '*') {
      star = from;
      from += 1;
      resume = at;
    } else if (from < pattern.length && pattern[from] === name[at]) {
      from += 1;
      at += 1;
    } else if (star >= 0) {
      from = star + 1;
      resume += 1;
      at = resume;
    } else {
      return false;
    }
  }

  while (pattern[from] === '*') {
    from += 1;
  }

  return from === pattern.length;
}
