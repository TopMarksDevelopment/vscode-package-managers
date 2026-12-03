/**
 * The PEP 508 rule for a project name: ASCII letters, digits, `.`, `_` and `-`, starting and ending
 * with a letter or a digit. A name becomes part of an index address and of a command line, so
 * nothing else passes, whatever a manifest wrote. 214 is far more than any index allows.
 */
const PACKAGE_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,212}[A-Za-z0-9])?$/u;

/**
 * A PEP 440 version as a message or a command may carry it: already normalised, so there is one
 * spelling of each version and none starts with `-` or holds a space. Every part is bounded and no
 * two parts can match the same text, so a match takes time that grows with the text.
 */
const VERSION =
  /^(?:\d{1,15}!)?\d{1,15}(?:\.\d{1,15}){0,15}(?:(?:a|b|rc)\d{1,15})?(?:\.post\d{1,15})?(?:\.dev\d{1,15})?(?:\+[a-z0-9]{1,32}(?:\.[a-z0-9]{1,32}){0,7})?$/u;

const MAX_VERSION = 128;

/** A group or an extra, as PEP 685 and PEP 735 name them: the same alphabet as a project name. */
const SECTION_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,62}[A-Za-z0-9])?$/u;

export function isValidPackageName(name: string): boolean {
  return PACKAGE_NAME.test(name);
}

/** Whether text is a version in its normalised spelling, which is the only one sent or run. */
export function isValidVersion(version: string): boolean {
  return version.length <= MAX_VERSION && VERSION.test(version);
}

export function isValidSectionName(name: string): boolean {
  return SECTION_NAME.test(name);
}

/**
 * Whether two sections are the same table of a project. A group's and an extra's name are compared
 * as PEP 685 and PEP 735 compare them, which is how a package's name is compared.
 */
export function sameSection(
  left: { readonly kind: string; readonly name?: string },
  right: { readonly kind: string; readonly name?: string },
): boolean {
  if (left.kind !== right.kind) {
    return false;
  }

  if (left.name === undefined || right.name === undefined) {
    return left.name === right.name;
  }

  return isValidPackageName(left.name) && isValidPackageName(right.name)
    ? normalizeName(left.name) === normalizeName(right.name)
    : left.name === right.name;
}

/**
 * PEP 503: names are compared in lower case with every run of `-`, `_` and `.` as one `-`, so
 * `Alpha_Pkg`, `alpha.pkg` and `alpha-pkg` are one project. Throws for text that is not a name, so
 * no other text reaches an address.
 */
export function normalizeName(name: string): string {
  if (!isValidPackageName(name)) {
    throw new Error(`${name.slice(0, 64)} is not a valid package name.`);
  }

  let normalized = '';
  let separated = false;

  for (const character of name.toLowerCase()) {
    if (character === '-' || character === '_' || character === '.') {
      separated = true;
    } else {
      normalized += separated ? `-${character}` : character;
      separated = false;
    }
  }

  return normalized;
}
