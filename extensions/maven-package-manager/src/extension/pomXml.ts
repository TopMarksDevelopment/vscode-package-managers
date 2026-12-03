import { XMLParser, XMLValidator } from 'fast-xml-parser';

/**
 * The reader of `pom.xml` and `settings.xml`. Maven's own reader decodes XML's character references
 * and refuses entities it does not know (seen), so the parser is given the text with entities left
 * as written and this module decodes the few XML defines. A document type declaration of any kind is
 * refused before the parser sees the text, which rules out entity expansion and external entities.
 */

/** 2 MB, as the Go manager reads a `go.mod`: a POM is a few kilobytes, a large one a few hundred. */
export const MAX_POM_CHARACTERS = 2 * 1024 * 1024;

/** Far deeper than a POM needs (about eight levels), and shallow enough for recursion. */
const MAX_DEPTH = 100;
const MAX_DEPENDENCIES = 5_000;
const MAX_PROPERTIES = 2_000;
const MAX_MODULES = 1_000;
const MAX_PROFILES = 100;

export interface XmlNode {
  readonly children: readonly XmlNode[];
  /** 1-based line of the element's start tag. */
  readonly line: number;
  readonly name: string;
  /** The element's own text, references decoded and trimmed; comments are not text. */
  readonly text: string;
}

export type XmlRead =
  { readonly ok: true; readonly root: XmlNode } | { readonly ok: false; readonly reason: string };

export interface PomDependency {
  readonly artifactId?: string;
  readonly classifier?: string;
  readonly groupId?: string;
  readonly line: number;
  readonly optional?: string;
  readonly scope?: string;
  readonly type?: string;
  readonly version?: string;
  /** The line of `<version>`, where the version is written. */
  readonly versionLine?: number;
}

export interface PomParentReference {
  readonly artifactId?: string;
  readonly groupId?: string;
  readonly line: number;
  /** Absent when the element is absent (Maven then uses `../pom.xml`); empty when it is empty. */
  readonly relativePath?: string;
  readonly version?: string;
}

export interface PomProperty {
  readonly line: number;
  readonly value: string;
}

export interface PomProfile {
  /** `activeByDefault` is true; Maven then applies it unless another profile of the POM is active. */
  readonly activeByDefault: boolean;
  /** What would turn it on, phrased from what is written; never decided. */
  readonly activation?: string;
  readonly dependencies: readonly PomDependency[];
  readonly id?: string;
  readonly managed: readonly PomDependency[];
  readonly properties: ReadonlyMap<string, PomProperty>;
}

export interface PomDocument {
  readonly artifactId?: string;
  readonly dependencies: readonly PomDependency[];
  /** It declares `<repositories>` or `<pluginRepositories>`, which are never asked. */
  readonly declaresRepositories: boolean;
  readonly groupId?: string;
  readonly managed: readonly PomDependency[];
  readonly modules: readonly string[];
  readonly packaging?: string;
  readonly parent?: PomParentReference;
  readonly profiles: readonly PomProfile[];
  /** Each name's last value, as Maven keeps it (seen). */
  readonly properties: ReadonlyMap<string, PomProperty>;
  readonly version?: string;
  readonly versionLine?: number;
}

export type PomRead =
  | { readonly ok: true; readonly pom: PomDocument }
  | { readonly ok: false; readonly reason: string };

class PomError extends Error {}

// Typed as the `Symbol` wrapper by the library; it is a symbol.
const METADATA = XMLParser.getMetaDataSymbol() as unknown as symbol;

/**
 * Put before every element name inside the parser and taken off again here, so a name the parser
 * would refuse or rename for its own objects' sake (`constructor`, `toString`, `__proto__`) reaches
 * this module as written. Names end up as keys of `Map`s, never of objects. A space is never part
 * of an XML name, so the prefix cannot be confused with one, and it is put on only once: the parser
 * transforms a self-closing element's name twice.
 */
const NAME_PREFIX = ' ';

const parser = new XMLParser({
  captureMetaData: true,
  ignoreAttributes: true,
  ignoreDeclaration: true,
  ignorePiTags: true,
  maxNestedTags: MAX_DEPTH,
  parseTagValue: false,
  preserveOrder: true,
  // Entities are decoded here, by XML's rules only, so nothing a document declares is expanded.
  processEntities: false,
  transformTagName: (name) => (name.startsWith(NAME_PREFIX) ? name : `${NAME_PREFIX}${name}`),
  trimValues: false,
});

const NAMED_REFERENCES: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['apos', "'"],
  ['gt', '>'],
  ['lt', '<'],
  ['quot', '"'],
]);

/** Reads an XML document whose root element must be `rootName`, unprefixed. */
export function readXml(text: string, rootName: string): XmlRead {
  try {
    return { ok: true, root: parseRoot(text, rootName) };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof PomError ? error.message : 'It is not well-formed XML.',
    };
  }
}

/** Reads a `pom.xml`, or says in a sentence why it is not read. */
export function readPom(text: string): PomRead {
  try {
    return { ok: true, pom: readProject(parseRoot(text, 'project')) };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof PomError ? error.message : 'It is not well-formed XML.',
    };
  }
}

function parseRoot(text: string, rootName: string): XmlNode {
  if (text.length > MAX_POM_CHARACTERS) {
    throw new PomError('It is larger than 2 MB, which is more than is read.');
  }

  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  // Before the parser: a declaration can define entities, and none is wanted. A comment that
  // happens to contain these characters is refused too, which no real POM is.
  if (/<!DOCTYPE/iu.test(body)) {
    throw new PomError('It has a document type declaration, which is not read.');
  }

  const validation = XMLValidator.validate(body);

  if (validation !== true) {
    throw new PomError(
      `It is not well-formed XML (line ${validation.err.line}): ${validation.err.msg}`,
    );
  }

  let parsed: unknown;

  try {
    parsed = parser.parse(body);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';

    throw new PomError(
      /nested/iu.test(message)
        ? `Its elements are nested more than ${MAX_DEPTH} deep, which no POM is.`
        : 'It could not be read as XML.',
    );
  }

  const lines = lineStarts(body);
  const roots = (Array.isArray(parsed) ? (parsed as unknown[]) : []).flatMap((node) =>
    toNode(node, lines),
  );
  const root = roots[0];

  if (roots.length !== 1 || root?.name !== rootName) {
    throw new PomError(`Its root element is not <${rootName}>.`);
  }

  return root;
}

/** Offsets of each line's first character, for a binary search from an element's offset. */
function lineStarts(text: string): number[] {
  const starts = [0];

  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) {
    starts.push(index + 1);
  }

  return starts;
}

function lineOf(lines: readonly number[], offset: number): number {
  let low = 0;
  let high = lines.length - 1;

  while (low < high) {
    const middle = (low + high + 1) >> 1;

    if ((lines[middle] ?? 0) <= offset) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }

  return low + 1;
}

/** One entry of the parser's ordered output, as this module's own node; text entries are none. */
function toNode(entry: unknown, lines: readonly number[]): XmlNode[] {
  if (typeof entry !== 'object' || entry === null) {
    return [];
  }

  const record = entry as Record<string, unknown> & { [METADATA]?: { startIndex?: number } };
  const key = Object.keys(record).find((candidate) => candidate.startsWith(NAME_PREFIX));

  if (key === undefined) {
    return [];
  }

  const name = key.slice(NAME_PREFIX.length);
  const content = record[key];
  const items = Array.isArray(content) ? (content as unknown[]) : [];
  const text = items
    .map((item) =>
      typeof item === 'object' && item !== null && '#text' in item
        ? String((item as Record<string, unknown>)['#text'])
        : '',
    )
    .join('');
  const metadata = record[METADATA];

  return [
    {
      children: items.flatMap((item) => toNode(item, lines)),
      line: lineOf(lines, metadata?.startIndex ?? 0),
      name,
      text: decodeReferences(text).trim(),
    },
  ];
}

/** XML's five names and numeric references; anything else Maven refuses, and so does this. */
function decodeReferences(text: string): string {
  if (!text.includes('&')) {
    return text;
  }

  return text.replace(/&([^;&\s]{0,32});?/gu, (match, reference: string) => {
    if (!match.endsWith(';')) {
      throw new PomError('It has an "&" that does not start a reference.');
    }

    const named = NAMED_REFERENCES.get(reference);

    if (named !== undefined) {
      return named;
    }

    const numeric = /^#(?:x([0-9A-Fa-f]{1,6})|([0-9]{1,7}))$/u.exec(reference);
    const code = numeric
      ? numeric[1] !== undefined
        ? Number.parseInt(numeric[1], 16)
        : Number(numeric[2])
      : undefined;

    if (code === undefined) {
      throw new PomError(`It uses the entity &${reference};, which XML does not define.`);
    }

    if (!isXmlCharacter(code)) {
      throw new PomError(`It has a reference (&${reference};) to no character XML allows.`);
    }

    return String.fromCodePoint(code);
  });
}

function isXmlCharacter(code: number): boolean {
  return (
    code === 0x9 ||
    code === 0xa ||
    code === 0xd ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff)
  );
}

function readProject(project: XmlNode): PomDocument {
  const parent = only(project, 'parent');
  const version = only(project, 'version');
  const repositories = only(project, 'repositories') ?? only(project, 'pluginRepositories');

  return {
    dependencies: readDependencies(only(project, 'dependencies')),
    declaresRepositories: repositories !== undefined && repositories.children.length > 0,
    managed: readDependencies(only(only(project, 'dependencyManagement'), 'dependencies')),
    modules: limited(
      (only(project, 'modules')?.children ?? []).filter((child) => child.name === 'module'),
      MAX_MODULES,
      'modules',
    ).map((module) => module.text),
    profiles: limited(
      (only(project, 'profiles')?.children ?? []).filter((child) => child.name === 'profile'),
      MAX_PROFILES,
      'profiles',
    ).map(readProfile),
    properties: readProperties(only(project, 'properties')),
    ...optionalText(project, 'artifactId'),
    ...optionalText(project, 'groupId'),
    ...optionalText(project, 'packaging'),
    ...(parent ? { parent: readParent(parent) } : {}),
    ...(version ? { version: version.text, versionLine: version.line } : {}),
  };
}

function readParent(parent: XmlNode): PomParentReference {
  const relativePath = only(parent, 'relativePath');

  return {
    line: parent.line,
    ...optionalText(parent, 'artifactId'),
    ...optionalText(parent, 'groupId'),
    ...optionalText(parent, 'version'),
    ...(relativePath ? { relativePath: relativePath.text } : {}),
  };
}

function readProfile(profile: XmlNode): PomProfile {
  const activation = only(profile, 'activation');
  const activeByDefault = only(activation, 'activeByDefault')?.text === 'true';
  const described = activation ? describeActivation(activation, activeByDefault) : undefined;

  return {
    activeByDefault,
    dependencies: readDependencies(only(profile, 'dependencies')),
    managed: readDependencies(only(only(profile, 'dependencyManagement'), 'dependencies')),
    properties: readProperties(only(profile, 'properties')),
    ...optionalText(profile, 'id'),
    ...(described ? { activation: described } : {}),
  };
}

/** Phrased from what is written, never decided: the build machine is not this one. */
function describeActivation(activation: XmlNode, activeByDefault: boolean): string | undefined {
  if (activeByDefault) {
    return 'on by default';
  }

  const property = only(only(activation, 'property'), 'name')?.text;
  const parts = [
    property ? `when the property ${property} is set` : undefined,
    only(activation, 'jdk') ? 'on some JDKs' : undefined,
    only(activation, 'os') ? 'on some operating systems' : undefined,
    only(activation, 'file') ? 'when a file exists or is missing' : undefined,
  ].filter((part): part is string => part !== undefined);

  return parts.length > 0 ? parts.join(', ') : undefined;
}

function readProperties(properties: XmlNode | undefined): Map<string, PomProperty> {
  const read = new Map<string, PomProperty>();

  for (const property of limited(properties?.children ?? [], MAX_PROPERTIES, 'properties')) {
    // Delete first so the last definition also takes the last place, as Maven's order has it.
    read.delete(property.name);
    read.set(property.name, { line: property.line, value: property.text });
  }

  return read;
}

function readDependencies(dependencies: XmlNode | undefined): PomDependency[] {
  return limited(
    (dependencies?.children ?? []).filter((child) => child.name === 'dependency'),
    MAX_DEPENDENCIES,
    'dependencies',
  ).map((dependency) => {
    const version = only(dependency, 'version');

    return {
      line: dependency.line,
      ...optionalText(dependency, 'artifactId'),
      ...optionalText(dependency, 'classifier'),
      ...optionalText(dependency, 'groupId'),
      ...optionalText(dependency, 'optional'),
      ...optionalText(dependency, 'scope'),
      ...optionalText(dependency, 'type'),
      ...(version ? { version: version.text, versionLine: version.line } : {}),
    };
  });
}

function limited<Item>(items: readonly Item[], max: number, what: string): readonly Item[] {
  if (items.length > max) {
    throw new PomError(
      `It has more than ${max.toLocaleString('en-GB')} ${what} in one list, more than is read.`,
    );
  }

  return items;
}

/** The one child of that name; two are refused, as Maven's strict reader refuses a duplicated tag. */
function only(node: XmlNode | undefined, name: string): XmlNode | undefined {
  let found: XmlNode | undefined;

  for (const child of node?.children ?? []) {
    if (child.name === name) {
      if (found) {
        throw new PomError(
          `It has two <${name}> elements in one <${node?.name ?? ''}> (line ${child.line}).`,
        );
      }

      found = child;
    }
  }

  return found;
}

function optionalText<Key extends string>(
  node: XmlNode,
  name: Key,
): { readonly [K in Key]?: string } {
  const child = only(node, name);

  return (child ? { [name]: child.text } : {}) as { readonly [K in Key]?: string };
}
