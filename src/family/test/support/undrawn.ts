/**
 * The colour rules of the stylesheet that no audit scenario drew, sorted by whether the fixture
 * gives a reason. A rule is either drawn by a scenario or has a stated reason it cannot be, so a
 * new rule, or a reason that went stale because a scenario now draws it, shows up in the report.
 */
export interface UndrawnRules {
  /** Not drawn, and nothing says why: add a scenario, or a reason to the fixture. */
  readonly unexplained: readonly string[];
  /** Not drawn, with the fixture's reason. */
  readonly explained: readonly (readonly [selector: string, reason: string])[];
  /** Has a reason but was drawn, or is not in the stylesheet: the reason is out of date. */
  readonly stale: readonly string[];
}

export function sortUndrawn(
  allSelectors: readonly string[],
  unmatched: readonly string[],
  reasons: Readonly<Record<string, string>>,
): UndrawnRules {
  const undrawn = new Set(unmatched);
  const known = new Set(allSelectors);

  return {
    explained: unmatched.flatMap((selector) => {
      const reason = reasons[selector];
      return reason ? [[selector, reason] as const] : [];
    }),
    stale: Object.keys(reasons).filter(
      (selector) => !undrawn.has(selector) || !known.has(selector),
    ),
    unexplained: unmatched.filter((selector) => !reasons[selector]),
  };
}

/**
 * A selector list's selectors: split at the commas that separate them, not at those inside
 * `:not(…)`, `:is(…)` or an attribute's brackets, which belong to one selector. The audit's page
 * script (`scripts/contrast/probe.mjs`) has the same function, since it cannot import this one.
 */
export function splitSelectorList(list: string): string[] {
  const selectors: string[] = [];
  let depth = 0;
  let start = 0;

  for (let index = 0; index < list.length; index += 1) {
    const character = list[index];

    if (character === '(' || character === '[') {
      depth += 1;
    } else if ((character === ')' || character === ']') && depth > 0) {
      depth -= 1;
    } else if (character === ',' && depth === 0) {
      selectors.push(list.slice(start, index));
      start = index + 1;
    }
  }

  return [...selectors, list.slice(start)];
}

/**
 * The selectors of a stylesheet, written as the browser serialises them (double quotes), which is
 * how the audit reports them. Rules inside an at-rule are read too; keyframe steps are not selectors.
 */
export function selectorsOf(css: string): string[] {
  const rules = css.replace(/\/\*[\s\S]*?\*\//gu, '');
  const selectors = new Set<string>();

  for (const match of rules.matchAll(/([^{};]+)\{/gu)) {
    const prelude = (match[1] ?? '').trim();

    if (prelude.startsWith('@') || /^(from|to|\d+%)(\s*,\s*(from|to|\d+%))*$/u.test(prelude)) {
      continue;
    }

    for (const selector of splitSelectorList(prelude)) {
      selectors.add(selector.trim().replace(/\s+/gu, ' ').replace(/'/gu, '"'));
    }
  }

  return [...selectors];
}
