import { XMLParser, XMLValidator } from 'fast-xml-parser';

import { asLink, asRecord, asTags, asText, optional } from './feedData';
import type { FeedDependency, FeedDependencyGroup, PackageVersionMetadata } from './packageFeed';

export interface Nuspec {
  readonly metadata: Omit<PackageVersionMetadata, 'iconSource'>;
  /** Path of an icon embedded in the package, when the nuspec declares one. */
  readonly embeddedIcon?: string;
  readonly iconUrl?: string;
}

const parser = new XMLParser({
  attributeNamePrefix: '@_',
  ignoreAttributes: false,
  isArray: (tagName) => tagName === 'group' || tagName === 'dependency',
  parseAttributeValue: false,
  parseTagValue: false,
  removeNSPrefix: true,
  trimValues: true,
});

export function parseNuspec(xml: string): Nuspec {
  const text = xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml;

  if (XMLValidator.validate(text) !== true) {
    throw new Error('The package manifest is not well-formed XML.');
  }

  const metadata = asRecord(asRecord(asRecord(parser.parse(text))?.package)?.metadata);
  const id = asText(metadata?.id, 100);
  const version = asText(metadata?.version, 100);

  if (!metadata || !id || !version) {
    throw new Error('The package manifest has no id or version.');
  }

  const license = asRecord(metadata.license);
  const licenseType = asText(license?.['@_type'], 20);
  const licenseValue = asText(license?.['#text'] ?? metadata.license, 500);
  const licenseUrl = asLink(metadata.licenseUrl);
  const embeddedIcon = asText(metadata.icon, 500);
  const iconUrl = asLink(metadata.iconUrl);

  return {
    metadata: {
      dependencyGroups: readDependencies(metadata.dependencies),
      id,
      requireLicenseAcceptance: asText(metadata.requireLicenseAcceptance)?.toLowerCase() === 'true',
      tags: asTags(metadata.tags),
      version,
      vulnerabilities: [],
      ...optional('authors', asText(metadata.authors, 1000)),
      ...optional('description', asText(metadata.description)),
      ...optional('licenseExpression', licenseType === 'expression' ? licenseValue : undefined),
      ...optional('licenseFile', licenseType === 'file' ? licenseValue : undefined),
      ...optional('licenseUrl', licenseUrl),
      ...optional('projectUrl', asLink(metadata.projectUrl)),
      ...optional('summary', asText(metadata.summary)),
      ...optional('title', asText(metadata.title, 200)),
    },
    ...(embeddedIcon ? { embeddedIcon } : {}),
    ...(iconUrl ? { iconUrl } : {}),
  };
}

function readDependencies(value: unknown): FeedDependencyGroup[] {
  const dependencies = asRecord(value);

  if (!dependencies) {
    return [];
  }

  const groups = Array.isArray(dependencies.group) ? dependencies.group : [];

  if (groups.length === 0) {
    const flat = readDependencyList(dependencies.dependency);
    return flat.length > 0 ? [{ dependencies: flat }] : [];
  }

  return groups.flatMap((group): FeedDependencyGroup[] => {
    const record = asRecord(group);
    const targetFramework = asText(record?.['@_targetFramework'], 200);
    return [
      {
        dependencies: readDependencyList(record?.dependency),
        ...(targetFramework ? { targetFramework } : {}),
      },
    ];
  });
}

function readDependencyList(value: unknown): FeedDependency[] {
  return (Array.isArray(value) ? value : []).flatMap((dependency) => {
    const record = asRecord(dependency);
    const id = asText(record?.['@_id'], 100);
    const range = asText(record?.['@_version'], 200);
    return id ? [{ id, ...(range ? { range } : {}) }] : [];
  });
}
