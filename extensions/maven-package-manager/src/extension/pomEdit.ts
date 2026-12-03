import type { TextEdit, XmlElement } from '../../../../src/family/extension/xmlScan';
import {
  applyTextEdits,
  detectNewline,
  fullLineRange,
  lineIndent,
  lineStart,
  scanXml,
  XmlScanError,
} from '../../../../src/family/extension/xmlScan';
import { isPlainId } from '../shared/coordinates';
import type { PomDependency, PomDocument, PomProfile, PomProperty } from './pomXml';
import { MAX_POM_CHARACTERS, readPom } from './pomXml';

/**
 * The manager's own `pom.xml` editor, under the family rule for a file no tool edits
 * (docs/architecture/package-manager-family.md#editing-a-file-no-tool-edits): it replaces the text
 * of one `<version>` or property, adds one `<dependency>` or removes one, as text spliced into the
 * file with the family's scanner, so every byte outside an edit is the file's own. The result is read
 * again with the manager's POM reader and compared, as a whole, with the document the edits mean;
 * any difference, and nothing is written. What it cannot place exactly, it refuses with the reason.
 */

/** Which list a dependency is in: the project's `<dependencies>`, or its `dependencyManagement`'s. */
export type DependencySection = 'dependencies' | 'managed';

/** A `<dependency>` element, by its coordinates as the POM writes them. */
export interface DependencyLocator {
  readonly artifactId: string;
  readonly classifier?: string;
  readonly groupId: string;
  /** The profile, by id, whose list it is in; absent for the project's own. */
  readonly profile?: string;
  readonly section: DependencySection;
  /** Absent when the POM writes none, which Maven reads as `jar`. */
  readonly type?: string;
}

export type PomEdit =
  | { readonly kind: 'setProperty'; readonly name: string; readonly value: string }
  | {
      readonly dependency: DependencyLocator;
      readonly kind: 'setVersion';
      readonly value: string;
    }
  | {
      readonly artifactId: string;
      readonly groupId: string;
      readonly kind: 'addDependency';
      /** Absent when the version is left to the project's management. */
      readonly version?: string;
    }
  | { readonly dependency: DependencyLocator; readonly kind: 'removeDependency' };

export type EditResult =
  { readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: string };

/**
 * A version or range as the editor writes it: Maven's version characters and a range's brackets,
 * nothing that would need escaping or could be read as an expression or markup.
 */
const WRITABLE_VERSION = /^[A-Za-z0-9._+\-[\](),]{1,200}$/u;

class EditRefusal extends Error {}

/** Applies every edit to the text it was given, or refuses them all with the first reason. */
export function applyPomEdits(text: string, edits: readonly PomEdit[]): EditResult {
  try {
    return { ok: true, text: edit(text, edits) };
  } catch (error) {
    if (error instanceof EditRefusal || error instanceof XmlScanError) {
      return { ok: false, reason: error.message };
    }

    throw error;
  }
}

function edit(text: string, edits: readonly PomEdit[]): string {
  if (text.length > MAX_POM_CHARACTERS) {
    throw new EditRefusal('It is larger than 2 MB, which is more than is edited.');
  }

  refuseOtherEncoding(text);
  const read = readPom(text);

  if (!read.ok) {
    throw new EditRefusal(read.reason);
  }

  const root = scanXml(text, 'pom.xml');
  refusePrefixes(root);
  const document = read.pom;
  let expected: PomDocument = document;
  const changes: TextEdit[] = [];

  for (const item of edits) {
    switch (item.kind) {
      case 'setProperty': {
        checkVersion(item.value);
        const element = onlyChild(onlyChild(root, 'properties'), item.name, 'property');
        changes.push(replaceText(text, element, item.value));
        expected = {
          ...expected,
          properties: withProperty(expected.properties, item.name, item.value),
        };
        break;
      }
      case 'setVersion': {
        checkVersion(item.value);
        const found = locate(root, document, item.dependency);
        const version = onlyChild(found.element, 'version', 'version of that dependency');
        changes.push(replaceText(text, version, item.value));
        expected = replaceDependency(expected, item.dependency, found.index, (dependency) => ({
          ...dependency,
          version: item.value,
        }));
        break;
      }
      case 'addDependency': {
        if (!isPlainId(item.groupId) || !isPlainId(item.artifactId)) {
          throw new EditRefusal(
            `${item.groupId}:${item.artifactId} is not an artifact's coordinates.`,
          );
        }

        if (item.version !== undefined) {
          checkVersion(item.version);
        }

        if (
          document.dependencies.some(
            (dependency) =>
              dependency.groupId === item.groupId &&
              dependency.artifactId === item.artifactId &&
              (dependency.type ?? 'jar') === 'jar' &&
              dependency.classifier === undefined,
          )
        ) {
          throw new EditRefusal(
            `${item.groupId}:${item.artifactId} is already in its <dependencies>.`,
          );
        }

        changes.push(insertDependency(text, root, item));
        expected = {
          ...expected,
          dependencies: [
            ...expected.dependencies,
            {
              artifactId: item.artifactId,
              groupId: item.groupId,
              line: 0,
              ...(item.version === undefined ? {} : { version: item.version }),
            },
          ],
        };
        break;
      }
      case 'removeDependency': {
        const found = locate(root, document, item.dependency);
        changes.push({ ...removalRange(text, found.element, found.first), text: '' });
        expected = replaceDependency(expected, item.dependency, found.index, () => undefined);
        break;
      }
    }
  }

  let after: string;

  try {
    after = applyTextEdits(text, changes);
  } catch {
    throw new EditRefusal('Two of the changes are to the same element, so neither is made.');
  }

  const reread = readPom(after);

  if (!reread.ok) {
    throw new EditRefusal(`The edited file would not be read: ${reread.reason}`);
  }

  if (canonical(reread.pom) !== canonical(expected)) {
    throw new EditRefusal(
      'The edited file would not say exactly what was asked, so it is not written.',
    );
  }

  return after;
}

/** The writer reads strict UTF-8; a file that declares another encoding would be misread. */
function refuseOtherEncoding(text: string): void {
  const declaration = /^\uFEFF?<\?xml\s[^?]*?encoding\s*=\s*(["'])([^"']*)\1/u.exec(text);
  const encoding = declaration?.[2];

  if (encoding !== undefined && !/^utf-?8$/iu.test(encoding)) {
    throw new EditRefusal(`It declares the encoding ${encoding}, and only UTF-8 is edited here.`);
  }
}

/** Maven's reader matches names without a namespace prefix; a prefixed element is not edited. */
function refusePrefixes(element: XmlElement): void {
  if (element.name.includes(':')) {
    throw new EditRefusal(
      `It uses a namespace prefix (<${element.name}>), which is not edited here.`,
    );
  }

  for (const child of element.children) {
    refusePrefixes(child);
  }
}

function checkVersion(value: string): void {
  if (!WRITABLE_VERSION.test(value)) {
    throw new EditRefusal(`${JSON.stringify(value)} is not a version this editor writes.`);
  }
}

function children(element: XmlElement | undefined, name: string): XmlElement[] {
  return element?.children.filter((child) => child.name === name) ?? [];
}

/** The one child of that name: none, or more than one, is refused, never guessed between. */
function onlyChild(element: XmlElement | undefined, name: string, what = `<${name}>`): XmlElement {
  const found = children(element, name);

  if (found.length > 1) {
    throw new EditRefusal(`It has more than one ${what}, so which one to change is not clear.`);
  }

  const [only] = found;

  if (!only) {
    throw new EditRefusal(`It has no ${what} to change.`);
  }

  return only;
}

/**
 * The text of a simple element replaced, with the whitespace around it kept. An element holding a
 * comment, CDATA, a reference or a child is refused: Maven reads `2.0.9<!-- c -->` as `2.0.9`, so
 * replacing the text would drop the comment or put the version in the wrong place.
 */
function replaceText(text: string, element: XmlElement, value: string): TextEdit {
  if (element.selfClosing) {
    throw new EditRefusal(
      `<${element.name}/> is empty, and an empty element is not filled in here.`,
    );
  }

  const content = text.slice(element.openTagEnd, element.closeTagStart);

  if (content.includes('<!--') || content.includes('<![CDATA[')) {
    throw new EditRefusal(
      `<${element.name}> holds a comment or CDATA beside its value, which would be lost; change it by hand.`,
    );
  }

  if (content.includes('<')) {
    throw new EditRefusal(`<${element.name}> holds other elements, so it is not a value.`);
  }

  if (content.includes('&')) {
    throw new EditRefusal(
      `<${element.name}> is written with a character reference, which is not rewritten here.`,
    );
  }

  const leading = /^\s*/u.exec(content)?.[0].length ?? 0;
  const trailing = /\s*$/u.exec(content)?.[0].length ?? 0;

  return {
    end: element.closeTagStart - trailing,
    start: element.openTagEnd + leading,
    text: value,
  };
}

function profileOf(
  root: XmlElement,
  document: PomDocument,
  id: string,
): {
  readonly element: XmlElement;
  readonly profile: PomProfile;
} {
  const elements = children(onlyChild(root, 'profiles'), 'profile');
  const indexes = document.profiles.flatMap((profile, index) => (profile.id === id ? [index] : []));

  if (indexes.length !== 1 || elements.length !== document.profiles.length) {
    throw new EditRefusal(
      indexes.length > 1
        ? `It has more than one profile ${id}, so which one to change is not clear.`
        : `It has no profile ${id}.`,
    );
  }

  const index = indexes[0] as number;

  return {
    element: elements[index] as XmlElement,
    profile: document.profiles[index] as PomProfile,
  };
}

/** The list a locator names, as the reader read it and as the scanner sees it, in the same order. */
function listOf(
  root: XmlElement,
  document: PomDocument,
  locator: Pick<DependencyLocator, 'profile' | 'section'>,
): { readonly declared: readonly PomDependency[]; readonly elements: readonly XmlElement[] } {
  const owner =
    locator.profile === undefined ? undefined : profileOf(root, document, locator.profile);
  const element = owner?.element ?? root;
  const read = owner?.profile ?? document;
  const list =
    locator.section === 'managed'
      ? onlyChild(onlyChild(element, 'dependencyManagement'), 'dependencies')
      : onlyChild(element, 'dependencies');

  return {
    declared: locator.section === 'managed' ? read.managed : read.dependencies,
    elements: children(list, 'dependency'),
  };
}

function matches(dependency: PomDependency, locator: DependencyLocator): boolean {
  return (
    dependency.groupId === locator.groupId &&
    dependency.artifactId === locator.artifactId &&
    (dependency.type ?? 'jar') === (locator.type ?? 'jar') &&
    (dependency.classifier ?? '') === (locator.classifier ?? '')
  );
}

/** The one `<dependency>` the locator names: none, or two, is refused. */
function locate(
  root: XmlElement,
  document: PomDocument,
  locator: DependencyLocator,
): { readonly element: XmlElement; readonly first: boolean; readonly index: number } {
  const { declared, elements } = listOf(root, document, locator);
  const indexes = declared.flatMap((dependency, index) =>
    matches(dependency, locator) ? [index] : [],
  );
  const name = `${locator.groupId}:${locator.artifactId}`;

  if (indexes.length > 1) {
    throw new EditRefusal(
      `${name} is declared more than once in the same list, so which one to change is not clear.`,
    );
  }

  const index = indexes[0];

  if (index === undefined || elements.length !== declared.length) {
    throw new EditRefusal(`${name} is not declared there.`);
  }

  return { element: elements[index] as XmlElement, first: index === 0, index };
}

function withProperty(
  properties: ReadonlyMap<string, PomProperty>,
  name: string,
  value: string,
): ReadonlyMap<string, PomProperty> {
  const next = new Map(properties);
  const current = next.get(name);
  next.set(name, { line: current?.line ?? 0, value });
  return next;
}

function replaceDependency(
  document: PomDocument,
  locator: DependencyLocator,
  index: number,
  change: (dependency: PomDependency) => PomDependency | undefined,
): PomDocument {
  const apply = (list: readonly PomDependency[]): PomDependency[] =>
    list.flatMap((dependency, at) => {
      if (at !== index) {
        return [dependency];
      }

      const changed = change(dependency);
      return changed ? [changed] : [];
    });
  const key = locator.section === 'managed' ? 'managed' : 'dependencies';

  if (locator.profile === undefined) {
    return { ...document, [key]: apply(document[key]) };
  }

  return {
    ...document,
    profiles: document.profiles.map((profile) =>
      profile.id === locator.profile ? { ...profile, [key]: apply(profile[key]) } : profile,
    ),
  };
}

/**
 * The new `<dependency>`, after the last one and indented as it is, or, in an empty list, one level
 * in from the list. A list written one dependency to a line gets one more line like it.
 */
function insertDependency(
  text: string,
  root: XmlElement,
  item: Extract<PomEdit, { readonly kind: 'addDependency' }>,
): TextEdit {
  const lists = children(root, 'dependencies');

  if (lists.length !== 1) {
    throw new EditRefusal(
      lists.length === 0
        ? 'It has no <dependencies>, and one is not created here: add the list by hand first.'
        : 'It has more than one <dependencies>, so where to add is not clear.',
    );
  }

  const list = lists[0] as XmlElement;

  if (list.selfClosing) {
    throw new EditRefusal(
      'Its <dependencies/> is empty and self-closing, and is not rewritten here.',
    );
  }

  const newline = detectNewline(text);
  const fields: (readonly [string, string])[] = [
    ['groupId', item.groupId],
    ['artifactId', item.artifactId],
    ...(item.version === undefined ? [] : [['version', item.version] as const]),
  ];
  const last = children(list, 'dependency').at(-1);
  const listIndent = lineIndent(text, list) ?? '';
  const unit = indentUnit(text, root, list);

  if (last) {
    const indent = lineIndent(text, last) ?? `${listIndent}${unit}`;
    const firstField = last.children[0];
    const fieldIndent = firstField ? lineIndent(text, firstField) : undefined;
    const body =
      firstField && fieldIndent === undefined
        ? `<dependency>${fields.map(([name, value]) => `<${name}>${value}</${name}>`).join('')}</dependency>`
        : block(fields, indent, fieldIndent ?? `${indent}${unit}`, newline);

    return { end: last.end, start: last.end, text: `${newline}${indent}${body}` };
  }

  const indent = `${listIndent}${unit}`;
  const body = block(fields, indent, `${indent}${unit}`, newline);
  const closingAlone = /^[ \t]*$/u.test(
    text.slice(lineStart(text, list.closeTagStart), list.closeTagStart),
  );

  if (closingAlone && text.slice(list.openTagEnd, list.closeTagStart).includes('\n')) {
    const at = lineStart(text, list.closeTagStart);
    return { end: at, start: at, text: `${indent}${body}${newline}` };
  }

  return {
    end: list.closeTagStart,
    start: list.closeTagStart,
    text: `${newline}${indent}${body}${newline}${listIndent}`,
  };
}

function block(
  fields: readonly (readonly [string, string])[],
  indent: string,
  fieldIndent: string,
  newline: string,
): string {
  return [
    '<dependency>',
    ...fields.map(([name, value]) => `${fieldIndent}<${name}>${value}</${name}>`),
    `${indent}</dependency>`,
  ].join(newline);
}

/** One level of the file's indentation, from the list against the project; two spaces otherwise. */
function indentUnit(text: string, root: XmlElement, list: XmlElement): string {
  const outer = lineIndent(text, root) ?? '';
  const inner = lineIndent(text, list);

  return inner !== undefined && inner.length > outer.length && inner.startsWith(outer)
    ? inner.slice(outer.length)
    : '  ';
}

/**
 * An element's whole lines, and the blank line after it when it was the first in its list or a blank
 * line is before it too, so a removal does not leave a gap at the top of a list or two blank lines.
 */
function removalRange(
  text: string,
  element: XmlElement,
  first: boolean,
): { readonly end: number; readonly start: number } {
  const range = fullLineRange(text, element);

  if (range.start === element.start) {
    return range;
  }

  const blankAfter = /^[ \t]*\r?\n/u.exec(text.slice(range.end));
  const before = text.slice(lineStart(text, Math.max(range.start - 1, 0)), range.start);
  const blankBefore = range.start > 0 && /^[ \t]*\r?\n$/u.test(before);

  return blankAfter && (first || blankBefore)
    ? { end: range.end + blankAfter[0].length, start: range.start }
    : range;
}

/** The document as data, lines left out: what an edit must leave the same, and what it changes. */
function canonical(document: PomDocument): string {
  return JSON.stringify(document, (key, value: unknown) => {
    if (key === 'line' || key === 'versionLine') {
      return undefined;
    }

    return value instanceof Map ? [...(value as Map<string, unknown>).entries()] : value;
  });
}
