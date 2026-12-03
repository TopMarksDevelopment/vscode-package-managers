/**
 * Maven's version order, which is not semver: `1.0-alpha-1 < 1.0-beta < 1.0-M1 < 1.0-RC1 <
 * 1.0-SNAPSHOT < 1.0 == 1-final == 1.0.0 < 1.0-sp1 < 1.0-jre < 1.0.1`. It is Apache Maven 3.9.11's
 * `ComparableVersion` written again, and every answer of that class over a fixed list of versions
 * is kept in `test/fixtures/maven/version-order`, which the tests hold this to. A version is parsed
 * once into a tree of numbers, qualifiers and sub-lists, and two trees are compared item by item.
 *
 * Text is read as it is given. It is only ever given versions that may become part of a request
 * (`isPlainVersion`: ASCII, at most 200 characters), so nothing here handles other digits; the
 * walk is linear in the length, the nesting is at most that length, and a number of any length is a
 * `bigint`, so no version is slow to compare and none overflows.
 */

type Item =
  | { readonly kind: 'int'; readonly value: bigint }
  | { readonly kind: 'list'; readonly items: Item[] }
  | { readonly kind: 'string'; readonly text: string; readonly known: boolean };

/** Maven's qualifier order. Anything else is a later, unknown one, ordered by its text. */
const QUALIFIERS = ['alpha', 'beta', 'milestone', 'rc', 'snapshot', '', 'sp'] as const;
const RELEASE_RANK = String(QUALIFIERS.indexOf(''));
const ALIASES: Readonly<Record<string, string>> = { cr: 'rc', final: '', ga: '', release: '' };
/** `1.0-a1` is `1.0-alpha-1`, but only a single letter that a digit follows. */
const SHORT: Readonly<Record<string, string>> = { a: 'alpha', b: 'beta', m: 'milestone' };

const ZERO: Item = { kind: 'int', value: 0n };

function stringItem(text: string, followedByDigit: boolean): Item {
  const spelled = followedByDigit && text.length === 1 ? (SHORT[text] ?? text) : text;
  const canonical = Object.hasOwn(ALIASES, spelled) ? (ALIASES[spelled] ?? spelled) : spelled;

  return {
    kind: 'string',
    known: (QUALIFIERS as readonly string[]).includes(canonical),
    text: canonical,
  };
}

function parseItem(isDigit: boolean, text: string): Item {
  return isDigit ? { kind: 'int', value: BigInt(text) } : stringItem(text, false);
}

function isNull(item: Item): boolean {
  return item.kind === 'int'
    ? item.value === 0n
    : item.kind === 'string'
      ? item.text === ''
      : item.items.length === 0;
}

/** Drops the trailing items that equal nothing (`0`, `""`, an empty list), as Maven does. */
function normalize(list: Item & { readonly kind: 'list' }): void {
  for (let index = list.items.length - 1; index >= 0; index--) {
    const last = list.items[index];

    if (last === undefined) {
      continue;
    }

    if (isNull(last)) {
      list.items.splice(index, 1);
    } else if (last.kind !== 'list') {
      break;
    }
  }
}

function isDigitCode(code: number): boolean {
  return code >= 48 && code <= 57;
}

function parse(input: string): Item & { readonly kind: 'list' } {
  const version = input.toLowerCase();
  const root: Item & { readonly kind: 'list' } = { items: [], kind: 'list' };
  const stack: (Item & { readonly kind: 'list' })[] = [root];
  let list = root;
  let isDigit = false;
  let start = 0;
  const nest = (): void => {
    const child: Item & { readonly kind: 'list' } = { items: [], kind: 'list' };

    list.items.push(child);
    list = child;
    stack.push(child);
  };

  for (let index = 0; index < version.length; index++) {
    const code = version.charCodeAt(index);

    if (code === 46 /* . */) {
      list.items.push(index === start ? ZERO : parseItem(isDigit, version.slice(start, index)));
      start = index + 1;
    } else if (code === 45 /* - */) {
      list.items.push(index === start ? ZERO : parseItem(isDigit, version.slice(start, index)));
      start = index + 1;
      nest();
    } else if (isDigitCode(code)) {
      if (!isDigit && index > start) {
        // `1.0.0.X1 < 1.0.0-X2`: a text qualifier that a digit follows starts a list of its own.
        if (list.items.length > 0) {
          nest();
        }

        list.items.push(stringItem(version.slice(start, index), true));
        start = index;
        nest();
      }

      isDigit = true;
    } else {
      if (isDigit && index > start) {
        list.items.push(parseItem(true, version.slice(start, index)));
        start = index;
        nest();
      }

      isDigit = false;
    }
  }

  if (version.length > start) {
    if (!isDigit && list.items.length > 0) {
      nest();
    }

    list.items.push(parseItem(isDigit, version.slice(start)));
  }

  for (let index = stack.length - 1; index >= 0; index--) {
    const entry = stack[index];

    if (entry) {
      normalize(entry);
    }
  }

  return root;
}

/** A qualifier's place among the known ones, as text, so an unknown one sorts after them all. */
function qualifierRank(text: string): string {
  const index = (QUALIFIERS as readonly string[]).indexOf(text);

  return index === -1 ? `${String(QUALIFIERS.length)}-${text}` : String(index);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** `right` is undefined where the other side has run out of items, which counts as nothing. */
function compareItems(left: Item, right: Item | undefined): number {
  switch (left.kind) {
    case 'int':
      return right === undefined
        ? left.value === 0n
          ? 0
          : 1
        : right.kind === 'int'
          ? left.value < right.value
            ? -1
            : left.value > right.value
              ? 1
              : 0
          : 1;
    case 'string':
      return right === undefined
        ? compareText(qualifierRank(left.text), RELEASE_RANK)
        : right.kind === 'int'
          ? -1
          : right.kind === 'string'
            ? compareText(qualifierRank(left.text), qualifierRank(right.text))
            : -1;
    case 'list': {
      if (right === undefined) {
        const first = left.items[0];

        return first === undefined ? 0 : compareItems(first, undefined);
      }

      if (right.kind === 'int') {
        return -1;
      }

      if (right.kind === 'string') {
        return 1;
      }

      const length = Math.max(left.items.length, right.items.length);

      for (let index = 0; index < length; index++) {
        const l = left.items[index];
        const r = right.items[index];
        const result =
          l === undefined
            ? r === undefined
              ? 0
              : -compareItems(r, undefined)
            : compareItems(l, r);

        if (result !== 0) {
          return result;
        }
      }

      return 0;
    }
  }
}

const parsed = new Map<string, Item & { readonly kind: 'list' }>();

function parseOnce(version: string): Item & { readonly kind: 'list' } {
  const kept = parsed.get(version);

  if (kept) {
    return kept;
  }

  const tree = parse(version);

  // A list of thousands of versions is sorted by many comparisons of each; a refresh forgets none
  // of it, so the cache is bounded rather than grown for the life of the extension host.
  if (parsed.size >= 50_000) {
    parsed.clear();
  }

  parsed.set(version, tree);

  return tree;
}

/** Negative, zero or positive as Maven orders the two versions; `1.0` and `1-final` are equal. */
export function compareVersions(left: string, right: string): number {
  return compareItems(parseOnce(left), parseOnce(right));
}

function* strings(item: Item): Generator<Item & { readonly kind: 'string' }> {
  if (item.kind === 'string') {
    yield item;
  } else if (item.kind === 'list') {
    for (const child of item.items) {
      yield* strings(child);
    }
  }
}

/**
 * A pre-release is a version with a qualifier that Maven orders before the release: alpha, beta,
 * milestone, release candidate or snapshot, spelled any way it accepts (`a1`, `M1`, `cr2`). A
 * service pack, `RELEASE`, `Final`, `GA` and a flavour such as `jre` are not.
 */
export function isPrerelease(version: string): boolean {
  for (const item of strings(parseOnce(version))) {
    const rank = (QUALIFIERS as readonly string[]).indexOf(item.text);

    if (rank >= 0 && rank < QUALIFIERS.indexOf('')) {
      return true;
    }
  }

  return false;
}

/**
 * What a version is a flavour of: the text in it that is none of Maven's own qualifiers, lowercase,
 * in order (`jre` and `android` of Guava, `hoxton sr` of Spring Cloud's trains). Maven orders
 * `33.0.0-android` above `31.1-jre`, but moving from one flavour to the other is a change of
 * library build and not an update, so an update is offered within the flavour only.
 */
export function flavourOf(version: string): string {
  return [...strings(parseOnce(version))]
    .filter((item) => !item.known)
    .map((item) => item.text)
    .join(' ');
}
