interface GoVersion {
  readonly kind: string;
  readonly major: string;
  readonly minor: string;
  readonly patch: string;
  readonly pre: string;
}

const NONE: GoVersion = { kind: '', major: '', minor: '', patch: '', pre: '' };

/**
 * A `go` line's version, `1.21`, `1.21.0` or `1.21rc1`, read as Go's own `internal/gover` reads it
 * (Go 1.24.7). Go does not use semantic versions for itself: `1.21` is the language and sorts below
 * both `1.21rc1` and `1.21.0`, while before 1.21 `1.20` and `1.20.0` are the same. Numbers are kept
 * as text, so none overflows.
 */
function parse(text: string): GoVersion {
  const major = cutNumber(text);

  if (!major) {
    return NONE;
  }

  let rest = major.rest;

  if (rest === '') {
    return { kind: '', major: major.digits, minor: '0', patch: '0', pre: '' };
  }

  if (!rest.startsWith('.')) {
    return NONE;
  }

  const minor = cutNumber(rest.slice(1));

  if (!minor) {
    return NONE;
  }

  rest = minor.rest;

  if (rest === '') {
    return {
      kind: '',
      major: major.digits,
      minor: minor.digits,
      patch: compareNumbers(minor.digits, '21') < 0 ? '0' : '',
      pre: '',
    };
  }

  if (rest.startsWith('.')) {
    const patch = cutNumber(rest.slice(1));

    return patch && patch.rest === ''
      ? { kind: '', major: major.digits, minor: minor.digits, patch: patch.digits, pre: '' }
      : NONE;
  }

  const kind = /^[a-z]+/u.exec(rest)?.[0];

  if (!kind) {
    return NONE;
  }

  rest = rest.slice(kind.length);

  if (rest === '') {
    return { kind, major: major.digits, minor: minor.digits, patch: '', pre: '' };
  }

  const pre = cutNumber(rest);

  return pre && pre.rest === ''
    ? { kind, major: major.digits, minor: minor.digits, patch: '', pre: pre.digits }
    : NONE;
}

/** Digits, with no leading zero but a lone one; what follows them is returned. */
function cutNumber(text: string): { readonly digits: string; readonly rest: string } | undefined {
  const digits = /^\d+/u.exec(text)?.[0];

  if (!digits || (digits.startsWith('0') && digits.length > 1)) {
    return undefined;
  }

  return { digits, rest: text.slice(digits.length) };
}

function compareNumbers(left: string, right: string): -1 | 0 | 1 {
  if (left === right) {
    return 0;
  }

  if (left.length !== right.length) {
    return left.length < right.length ? -1 : 1;
  }

  return left < right ? -1 : 1;
}

export function isValidGoVersion(text: string): boolean {
  return parse(text) !== NONE;
}

/** -1, 0 or 1; a malformed version is lower than any other and equal to every other malformed one. */
export function compareGoVersions(left: string, right: string): -1 | 0 | 1 {
  const x = parse(left);
  const y = parse(right);

  const kind = x.kind === y.kind ? 0 : x.kind < y.kind ? -1 : 1;

  return (
    compareNumbers(x.major, y.major) ||
    compareNumbers(x.minor, y.minor) ||
    compareNumbers(x.patch, y.patch) ||
    kind ||
    compareNumbers(x.pre, y.pre)
  );
}
