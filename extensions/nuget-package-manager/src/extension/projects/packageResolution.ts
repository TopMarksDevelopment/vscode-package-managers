import type { FileReference, PackageReference } from '../../shared/model';
import { isValidPackageId } from '../../shared/packageId';
import { parseVersionRange } from '../packages/nugetVersion';
import type { MsbuildDocument, MsbuildItem } from './projectParser';

export interface LoadedMsbuildFile {
  readonly displayPath: string;
  readonly document: MsbuildDocument;
  readonly location: string;
  readonly text: string;
}

export interface ProjectContext {
  /** `Directory.Packages.props` files, nearest first, following explicit parent imports. */
  readonly centralPackageFiles: readonly LoadedMsbuildFile[];
  readonly directoryBuildProps?: LoadedMsbuildFile;
  readonly project: LoadedMsbuildFile;
}

export interface CentralVersionDefinition {
  readonly file: LoadedMsbuildFile;
  readonly items: readonly MsbuildItem[];
}

export interface ResolvedProject {
  readonly centralPackageManagement: boolean;
  readonly references: readonly PackageReference[];
}

const MAX_PROPERTY_EXPANSION_DEPTH = 8;
/**
 * The longest a version may be, before and after its properties are filled in. A real one is a few
 * dozen characters. A project file can make each property the next one many times over, so eight
 * levels of expansion would otherwise be that many to the power of eight, and the result goes to
 * the view.
 */
const MAX_VERSION_LENGTH = 1000;

/**
 * MSBuild imports `Directory.Build.props`, then `Directory.Packages.props`, then evaluates the
 * project body, so a later unconditional definition wins. Conditional definitions are ignored
 * because they cannot be evaluated without MSBuild.
 */
export function isCentralPackageManagementEnabled(context: ProjectContext): boolean {
  const value = evaluationOrder(context)
    .map((file) => file.document.properties.get('managepackageversionscentrally'))
    .filter((definition): definition is string => definition !== undefined)
    .at(-1);

  return value?.trim().toLowerCase() === 'true';
}

export function findCentralVersionDefinition(
  context: ProjectContext,
  id: string,
  elementName: 'globalPackageReferences' | 'packageVersions' = 'packageVersions',
): CentralVersionDefinition | undefined {
  for (const file of context.centralPackageFiles) {
    const items = file.document[elementName].filter((item) => samePackageId(item.id, id));

    if (items.length > 0) {
      return { file, items };
    }
  }

  return undefined;
}

export function resolveProjectPackages(context: ProjectContext): ResolvedProject {
  const centralPackageManagement = isCentralPackageManagementEnabled(context);
  const properties = mergedProperties(context);
  const references = context.project.document.packageReferences.map((item) =>
    centralPackageManagement
      ? resolveCentralReference(context, item, properties)
      : resolveProjectReference(context, item, properties),
  );
  references.push(
    ...resolveInheritedReferences(context, properties, centralPackageManagement, references),
  );

  if (centralPackageManagement) {
    references.push(...resolveGlobalReferences(context, properties, references));
  }

  return {
    centralPackageManagement,
    references: references.sort(
      (left, right) =>
        left.id.localeCompare(right.id, undefined, { sensitivity: 'base' }) ||
        (left.condition ?? '').localeCompare(right.condition ?? ''),
    ),
  };
}

export function samePackageId(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

export function toFileReference(file: LoadedMsbuildFile): FileReference {
  return { displayPath: file.displayPath, uri: file.location };
}

function resolveProjectReference(
  context: ProjectContext,
  item: MsbuildItem,
  properties: ReadonlyMap<string, string>,
  declaringFile: LoadedMsbuildFile = context.project,
): PackageReference {
  const base = baseReference(item);
  const updateBlockedReason = base.updateBlockedReason;

  if (!item.version) {
    return { ...base, versionOrigin: 'unspecified' };
  }

  const expansion = expandProperties(item.version, properties);
  return withVersion(
    { ...base, versionOrigin: 'project' },
    expansion,
    updateBlockedReason ?? propertyBlockReason(item.version, expansion, declaringFile),
  );
}

function resolveCentralReference(
  context: ProjectContext,
  item: MsbuildItem,
  properties: ReadonlyMap<string, string>,
  declaringFile: LoadedMsbuildFile = context.project,
): PackageReference {
  const base = baseReference(item);

  if (item.versionOverride) {
    const expansion = expandProperties(item.versionOverride, properties);
    return withVersion(
      { ...base, versionOrigin: 'versionOverride' },
      expansion,
      base.updateBlockedReason ??
        propertyBlockReason(item.versionOverride, expansion, declaringFile),
    );
  }

  if (item.version) {
    const expansion = expandProperties(item.version, properties);
    return withVersion(
      {
        ...base,
        issue:
          'NuGet rejects a Version on PackageReference when central package management is enabled (NU1008).',
        updateBlockedReason:
          base.updateBlockedReason ??
          `Move the version of ${item.id} to Directory.Packages.props or use VersionOverride before updating it here.`,
        versionOrigin: 'project',
      },
      expansion,
      undefined,
    );
  }

  const definition = findCentralVersionDefinition(context, item.id);

  if (!definition) {
    return {
      ...base,
      issue: `No PackageVersion for ${item.id} is defined in Directory.Packages.props (NU1010).`,
      versionOrigin: 'unspecified',
    };
  }

  return resolveCentralDefinition(base, definition, properties, 'central');
}

/**
 * `Directory.Build.props` is imported before the project body, so its `Include` items reach every
 * project below it, while its `Update` items run before any project item exists and change nothing.
 * A project that references the package itself takes precedence here. Only a version defined in
 * `Directory.Packages.props` can be changed without editing the shared file, which is left to the
 * user because it affects every project beneath it.
 */
function resolveInheritedReferences(
  context: ProjectContext,
  properties: ReadonlyMap<string, string>,
  centralPackageManagement: boolean,
  projectReferences: readonly PackageReference[],
): PackageReference[] {
  const file = context.directoryBuildProps;

  if (!file) {
    return [];
  }

  const seen = new Set(projectReferences.map((reference) => reference.id.toLowerCase()));
  const declaredIn = toFileReference(file);

  return file.document.packageReferences
    .filter((item) => item.kind === 'include' && !seen.has(item.id.toLowerCase()))
    .map((item) => {
      const resolved = centralPackageManagement
        ? resolveCentralReference(context, item, properties, file)
        : resolveProjectReference(context, item, properties, file);
      const sharedFileReason = `${item.id} is declared in ${file.displayPath}, which applies to every project below it; change it there.`;
      const updateBlockedReason =
        resolved.updateBlockedReason ??
        (resolved.versionOrigin === 'central' ? undefined : sharedFileReason);

      return {
        ...resolved,
        declaredIn,
        removeBlockedReason: resolved.removeBlockedReason ?? sharedFileReason,
        ...(updateBlockedReason ? { updateBlockedReason } : {}),
        ...(resolved.versionOrigin === 'project' ? { versionFile: declaredIn } : {}),
      };
    });
}

function resolveGlobalReferences(
  context: ProjectContext,
  properties: ReadonlyMap<string, string>,
  projectReferences: readonly PackageReference[],
): PackageReference[] {
  const seen = new Set(projectReferences.map((reference) => reference.id.toLowerCase()));
  const globalReferences: PackageReference[] = [];

  for (const file of context.centralPackageFiles) {
    for (const item of file.document.globalPackageReferences) {
      if (seen.has(item.id.toLowerCase())) {
        continue;
      }

      seen.add(item.id.toLowerCase());
      const definition = findCentralVersionDefinition(context, item.id, 'globalPackageReferences');

      if (definition) {
        globalReferences.push(
          resolveCentralDefinition(
            {
              ...baseReference(item),
              removeBlockedReason: `Global package references apply to every project; remove ${item.id} from ${definition.file.displayPath}.`,
            },
            definition,
            properties,
            'global',
          ),
        );
      }
    }
  }

  return globalReferences;
}

function resolveCentralDefinition(
  base: Omit<PackageReference, 'versionOrigin'>,
  definition: CentralVersionDefinition,
  properties: ReadonlyMap<string, string>,
  versionOrigin: 'central' | 'global',
): PackageReference {
  const versionFile = toFileReference(definition.file);
  const versions = definition.items
    .map((item) => item.version)
    .filter((version): version is string => version !== undefined);

  if (definition.items.length > 1) {
    return {
      ...base,
      updateBlockedReason: `${definition.file.displayPath} defines more than one version of ${base.id}; edit it directly.`,
      version: [...new Set(versions)].join(' | '),
      versionFile,
      versionOrigin,
    };
  }

  const [rawVersion] = versions;

  if (!rawVersion) {
    return {
      ...base,
      issue: `${definition.file.displayPath} does not specify a version for ${base.id}.`,
      versionFile,
      versionOrigin,
    };
  }

  const expansion = expandProperties(rawVersion, properties);
  return withVersion(
    { ...base, versionFile, versionOrigin },
    expansion,
    base.updateBlockedReason ?? propertyBlockReason(rawVersion, expansion, definition.file),
  );
}

function baseReference(item: MsbuildItem): Omit<PackageReference, 'versionOrigin'> {
  const reference: Omit<PackageReference, 'versionOrigin'> = {
    id: item.id,
    ...(item.condition ? { condition: item.condition } : {}),
  };

  if (!isValidPackageId(item.id)) {
    const reason = `The package identifier "${item.id}" uses MSBuild syntax that can't be changed automatically.`;
    return { ...reference, removeBlockedReason: reason, updateBlockedReason: reason };
  }

  if (item.kind === 'update') {
    return {
      ...reference,
      removeBlockedReason: `This project updates ${item.id} but it is included by another file; remove it there.`,
    };
  }

  return reference;
}

function withVersion(
  reference: PackageReference,
  expansion: PropertyExpansion,
  updateBlockedReason: string | undefined,
): PackageReference {
  const issue =
    reference.issue ??
    (expansion.unresolved
      ? undefined
      : parseVersionRange(expansion.value)
        ? undefined
        : `"${expansion.value}" is not a valid NuGet version.`);

  return {
    ...reference,
    version: expansion.value,
    ...(issue ? { issue } : {}),
    ...(updateBlockedReason ? { updateBlockedReason } : {}),
  };
}

interface PropertyExpansion {
  readonly unresolved: boolean;
  readonly usesProperties: boolean;
  readonly value: string;
}

function expandProperties(
  value: string,
  properties: ReadonlyMap<string, string>,
): PropertyExpansion {
  const usesProperties = value.includes('$(');
  // Too long to be a version, or to become one: it stays as it was written, which is what blocks a
  // change to it, cut short so that it cannot fill the view.
  const tooLong = (): PropertyExpansion => ({
    unresolved: usesProperties,
    usesProperties,
    value: value.slice(0, MAX_VERSION_LENGTH),
  });

  if (value.length > MAX_VERSION_LENGTH) {
    return tooLong();
  }

  let current = value;

  for (let depth = 0; depth < MAX_PROPERTY_EXPANSION_DEPTH && current.includes('$('); depth += 1) {
    let produced = 0;
    let overflowed = false;

    current = current.replace(/\$\(([A-Za-z_][\w.-]*)\)/gu, (reference, name: string) => {
      const replacement = properties.get(name.toLowerCase()) ?? reference;

      produced += replacement.length;
      overflowed ||= produced > MAX_VERSION_LENGTH;

      return overflowed ? reference : replacement;
    });

    if (overflowed) {
      return tooLong();
    }
  }

  return {
    unresolved: current.includes('$('),
    usesProperties,
    value: current,
  };
}

function propertyBlockReason(
  rawVersion: string,
  expansion: PropertyExpansion,
  file: LoadedMsbuildFile,
): string | undefined {
  if (!expansion.usesProperties) {
    return undefined;
  }

  return `The version is set by the MSBuild expression ${rawVersion} in ${file.displayPath}; change it where the property is defined.`;
}

function evaluationOrder(context: ProjectContext): LoadedMsbuildFile[] {
  return [
    ...(context.directoryBuildProps ? [context.directoryBuildProps] : []),
    ...[...context.centralPackageFiles].reverse(),
    context.project,
  ];
}

function mergedProperties(context: ProjectContext): Map<string, string> {
  const properties = new Map<string, string>();

  for (const file of evaluationOrder(context)) {
    for (const [name, value] of file.document.properties) {
      properties.set(name, value);
    }
  }

  return properties;
}
