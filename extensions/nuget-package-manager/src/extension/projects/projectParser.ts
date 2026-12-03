import { XMLParser, XMLValidator } from 'fast-xml-parser';

type XmlRecord = Record<string, unknown>;

export interface MsbuildItem {
  readonly condition?: string;
  readonly id: string;
  readonly kind: 'include' | 'update';
  readonly version?: string;
  readonly versionOverride?: string;
}

export interface MsbuildDocument {
  readonly globalPackageReferences: readonly MsbuildItem[];
  /** True when the file imports the next `Directory.Packages.props` above it. */
  readonly importsParentPackagesProps: boolean;
  readonly packageReferences: readonly MsbuildItem[];
  readonly packageVersions: readonly MsbuildItem[];
  /** Unconditional properties keyed by lower-case name; the last definition wins. */
  readonly properties: ReadonlyMap<string, string>;
}

type ItemElement = 'GlobalPackageReference' | 'PackageReference' | 'PackageVersion';

const ARRAY_ELEMENTS: ReadonlySet<string> = new Set([
  'GlobalPackageReference',
  'Import',
  'ItemGroup',
  'PackageReference',
  'PackageVersion',
  'PropertyGroup',
]);

const parser = new XMLParser({
  attributeNamePrefix: '@_',
  ignoreAttributes: false,
  isArray: (tagName) => ARRAY_ELEMENTS.has(tagName),
  parseAttributeValue: false,
  parseTagValue: false,
  processEntities: true,
  trimValues: true,
});

/** Parses a well-formed MSBuild file; malformed XML is rejected rather than parsed leniently. */
export function parseMsbuildDocument(xml: string): MsbuildDocument {
  assertWellFormedXml(xml);
  const project = parseProjectRoot(xml);
  const itemGroups = asArray(project.ItemGroup).filter(isRecord);

  return {
    globalPackageReferences: readItems(itemGroups, 'GlobalPackageReference'),
    importsParentPackagesProps: readImports(project).some(isParentPackagesPropsImport),
    packageReferences: readItems(itemGroups, 'PackageReference'),
    packageVersions: readItems(itemGroups, 'PackageVersion'),
    properties: readProperties(project),
  };
}

/** Throws when the text is not well-formed XML with a `Project` root element. */
export function assertWellFormedMsbuild(xml: string): void {
  assertWellFormedXml(xml);
  parseProjectRoot(xml);
}

function assertWellFormedXml(xml: string): void {
  const validation = XMLValidator.validate(stripBom(xml));

  if (validation !== true) {
    throw new Error(
      `The file is not well-formed XML (line ${validation.err.line}): ${validation.err.msg}`,
    );
  }
}

function parseProjectRoot(xml: string): XmlRecord {
  const document = parser.parse(stripBom(xml)) as unknown;
  const project = isRecord(document) ? document.Project : undefined;

  if (isRecord(project)) {
    return project;
  }

  if (project === '') {
    return {};
  }

  throw new Error('The project file does not contain a Project root element.');
}

function readItems(itemGroups: readonly XmlRecord[], elementName: ItemElement): MsbuildItem[] {
  return itemGroups.flatMap((itemGroup) => {
    const groupCondition = readText(itemGroup['@_Condition']);

    return asArray(itemGroup[elementName])
      .filter(isRecord)
      .flatMap((item): MsbuildItem[] => {
        const include = readText(item['@_Include']);
        const update = readText(item['@_Update']);
        const id = include ?? update;

        if (!id) {
          return [];
        }

        const condition = combineConditions(groupCondition, readText(item['@_Condition']));
        const version = readText(item['@_Version']) ?? readText(item.Version);
        const versionOverride =
          readText(item['@_VersionOverride']) ?? readText(item.VersionOverride);

        return [
          {
            id,
            kind: include ? 'include' : 'update',
            ...(condition ? { condition } : {}),
            ...(version ? { version } : {}),
            ...(versionOverride ? { versionOverride } : {}),
          },
        ];
      });
  });
}

function readProperties(project: XmlRecord): Map<string, string> {
  const properties = new Map<string, string>();

  for (const group of asArray(project.PropertyGroup).filter(isRecord)) {
    if (readText(group['@_Condition'])) {
      continue;
    }

    for (const [name, value] of Object.entries(group)) {
      if (name.startsWith('@_')) {
        continue;
      }

      for (const definition of asArray(value)) {
        if (isRecord(definition) && readText(definition['@_Condition'])) {
          continue;
        }

        properties.set(name.toLowerCase(), readText(definition) ?? '');
      }
    }
  }

  return properties;
}

function readImports(project: XmlRecord): string[] {
  return asArray(project.Import)
    .filter(isRecord)
    .flatMap((element) => readText(element['@_Project']) ?? []);
}

function isParentPackagesPropsImport(importPath: string): boolean {
  const lower = importPath.toLowerCase();
  return (
    lower.includes('directory.packages.props') &&
    (lower.includes('getpathoffileabove') || lower.includes('getdirectorynameoffileabove'))
  );
}

function combineConditions(
  groupCondition: string | undefined,
  itemCondition: string | undefined,
): string | undefined {
  if (groupCondition && itemCondition) {
    return `(${groupCondition}) and (${itemCondition})`;
  }

  return groupCondition ?? itemCondition;
}

function stripBom(xml: string): string {
  return xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml;
}

function asArray(value: unknown): unknown[] {
  if (value === undefined || value === null) {
    return [];
  }

  return Array.isArray(value) ? value : [value];
}

function isRecord(value: unknown): value is XmlRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }

  if (isRecord(value)) {
    return readText(value['#text']);
  }

  return undefined;
}
