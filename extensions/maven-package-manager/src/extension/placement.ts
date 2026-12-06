import { scanXml } from '../../../../src/family/extension/xmlScan';
import type { XmlElement } from '../../../../src/family/extension/xmlScan';
import { isRange } from '../shared/coordinates';
import type { PackageInstall } from '../shared/model';
import type { DependencyLocator, DependencySection } from './pomEdit';
import type { EffectiveDependency, ManagedEntry, Place, UsedProperty } from './pomModel';
import type { PomDependency, PomDocument } from './pomXml';

/**
 * Where a change to a dependency's version goes: where the version is actually set, as the model
 * builder worked it out. A literal is changed where it is written, a property at its definition, a
 * managed version in the `dependencyManagement` that sets it, each only in a workspace POM. A BOM,
 * a parent outside the workspace and anything the editor cannot see all of are refused, with the
 * reason, and the projects an edit changes are named so a shared edit is confirmed first.
 */

export interface AffectedProject {
  readonly projectName: string;
  readonly projectUri: string;
}

interface TargetBase {
  /** Every project with a declaration whose version this edit changes, its own included. */
  readonly affects: readonly AffectedProject[];
  /** Phrased: "the property guava.version in pom.xml". */
  readonly description: string;
  /** The same for every declaration the one edit serves. */
  readonly key: string;
  /** The workspace POM the edit is made in. */
  readonly location: string;
}

export type VersionTarget =
  | (TargetBase & { readonly kind: 'property'; readonly name: string })
  | (TargetBase & { readonly dependency: DependencyLocator; readonly kind: 'dependency' });

export interface RemovalTarget {
  readonly dependency: DependencyLocator;
  readonly location: string;
}

/** What a project's own POM needs for a dependency to be added to it. */
export interface ProjectEdits {
  readonly location: string;
  /** Its effective management, so an artifact it already manages is added without a version. */
  readonly managed: ReadonlyMap<string, ManagedEntry>;
}

/** Host-only: never posted to the webview, which is told only the reasons and names. */
export interface ChangeIndex {
  readonly projects: ReadonlyMap<string, ProjectEdits>;
  readonly removals: ReadonlyMap<string, RemovalTarget>;
  /** The text each workspace POM was read with, so a change can tell a file changed since. */
  readonly texts: ReadonlyMap<string, string>;
  /**
   * Each project's workspace POMs that its model, with any of its profiles, was read from: itself,
   * its parents, each workspace BOM it imports and theirs in turn, by location. A hold whose version
   * cannot be worked out keeps every one of them as it is (see `holdCheck.ts`).
   */
  readonly consulted: ReadonlyMap<string, readonly string[]>;
  /**
   * Each project's parents and BOMs, with any of its profiles, that could not be read, with why
   * (see `EffectiveModel`). A held declaration in a project with any is treated as of unknown
   * version (see `holdCheck.ts`).
   */
  readonly unreadable: ReadonlyMap<string, readonly string[]>;
  readonly versions: ReadonlyMap<string, VersionTarget>;
}

export const EMPTY_CHANGES: ChangeIndex = {
  projects: new Map(),
  consulted: new Map(),
  removals: new Map(),
  texts: new Map(),
  unreadable: new Map(),
  versions: new Map(),
};

export interface PlacementContext {
  readonly displayPath: (location: string) => string;
  /** Every workspace POM read, by location. */
  readonly documents: ReadonlyMap<string, PomDocument>;
  /** The workspace POMs whose lineage includes `location`, itself among them. */
  readonly inheritors: (location: string) => readonly string[];
  readonly texts: ReadonlyMap<string, string>;
}

type Placed<T> = { readonly target: T } | { readonly reason: string };

/** A version target before the projects it affects are known. */
export type UnplacedTarget = VersionTarget extends infer T
  ? T extends VersionTarget
    ? Omit<T, 'affects'>
    : never
  : never;

/** One declaration of one artifact in one project, as the view lists it. */
export function installKey(
  id: string,
  install: Pick<PackageInstall, 'classifier' | 'declaredAt' | 'profile' | 'projectUri' | 'type'>,
): string {
  return [
    install.projectUri,
    id,
    install.declaredAt.uri ?? install.declaredAt.label,
    install.declaredAt.line ?? '',
    install.profile ?? '',
    install.type ?? 'jar',
    install.classifier ?? '',
  ].join('|');
}

function where(context: PlacementContext, place: Place): string {
  const name =
    place.source.kind === 'remote'
      ? place.source.coordinates
      : context.displayPath(place.source.location);

  return place.line === undefined ? name : `${name} line ${place.line}`;
}

function locatorKey(location: string, locator: DependencyLocator): string {
  return [
    location,
    locator.section,
    locator.profile ?? '',
    locator.groupId,
    locator.artifactId,
    locator.type ?? 'jar',
    locator.classifier ?? '',
  ].join('#');
}

function propertyKey(location: string, name: string): string {
  return `${location}#property#${name}`;
}

/**
 * The dependency whose `<version>` (or, for a removal, whose `<dependency>`) starts on that line,
 * in any list of the POM. None, or two on one line, is no answer.
 */
function locatorAt(
  document: PomDocument,
  line: number,
  by: 'element' | 'version',
  sections: readonly DependencySection[] = ['dependencies', 'managed'],
): DependencyLocator | undefined {
  const lists: {
    readonly dependencies: readonly PomDependency[];
    readonly profile?: string;
    readonly section: DependencySection;
  }[] = [];
  const owners = [
    { managed: document.managed, own: document.dependencies, profile: undefined },
    ...document.profiles.map((profile) => ({
      managed: profile.managed,
      own: profile.dependencies,
      profile: profile.id,
    })),
  ];

  for (const owner of owners) {
    // A profile with no id cannot be named to the editor.
    if (owner.profile === undefined && owner !== owners[0]) {
      continue;
    }

    for (const section of sections) {
      lists.push({
        dependencies: section === 'managed' ? owner.managed : owner.own,
        section,
        ...(owner.profile === undefined ? {} : { profile: owner.profile }),
      });
    }
  }

  const found = lists.flatMap((list) =>
    list.dependencies
      .filter(
        (dependency) => (by === 'version' ? dependency.versionLine : dependency.line) === line,
      )
      .map((dependency) => ({ dependency, list })),
  );
  const only = found.length === 1 ? found[0] : undefined;

  if (!only || only.dependency.groupId === undefined || only.dependency.artifactId === undefined) {
    return undefined;
  }

  const { dependency, list } = only;

  return {
    artifactId: dependency.artifactId as string,
    groupId: dependency.groupId as string,
    section: list.section,
    ...(dependency.classifier === undefined ? {} : { classifier: dependency.classifier }),
    ...(dependency.type === undefined ? {} : { type: dependency.type }),
    ...(list.profile === undefined ? {} : { profile: list.profile }),
  };
}

/** Where a change of this declaration's version goes, without whom it affects; or why it cannot. */
export function placeVersion(
  row: EffectiveDependency,
  context: PlacementContext,
  hiddenUse: (location: string, name: string) => string | undefined,
): Placed<UnplacedTarget> {
  const setting = row.version;
  const value = setting?.value;

  if (!setting || value === undefined) {
    return {
      reason:
        `Its version could not be worked out, so it is not changed here. ${row.problem ?? setting?.problem ?? ''}`.trim(),
    };
  }

  if (isRange(value)) {
    return {
      reason: `Its version is the range ${value}, within which Maven's resolver chooses, so it is not changed here.`,
    };
  }

  if (setting.via === 'bom' && setting.bom) {
    return {
      reason: `Its version comes from the BOM ${setting.bom.coordinates}, imported in ${where(context, setting.bom.importedAt)}. A BOM's versions are not changed here: changing the import moves everything the BOM manages.`,
    };
  }

  const [property, ...others] = setting.properties;

  if (property) {
    const name = property.name;

    if (others.length > 0 || setting.written.trim() !== `\${${name}}`) {
      return {
        reason: `Its version is written ${setting.written}, which is more than one property or more than a property, so it is not changed here.`,
      };
    }

    const place = property.place;

    if (!place) {
      return {
        reason: `The property ${name} is not set in any POM read, so it is not changed here.`,
      };
    }

    if (place.source.kind === 'remote') {
      return {
        reason: `The property ${name} is set in the parent ${place.source.coordinates}, which is outside the workspace, so it is not changed here.`,
      };
    }

    const location = place.source.location;
    const document = context.documents.get(location);

    if (!document) {
      return {
        reason: `The property ${name} is set in ${context.displayPath(location)}, which is not edited here.`,
      };
    }

    const defined = document.properties.get(name);

    if (!defined || defined.line !== place.line) {
      return {
        reason: `The property ${name} is set in a profile of ${context.displayPath(location)}, which is not edited here.`,
      };
    }

    if (defined.value.includes('${')) {
      return {
        reason: `The property ${name} is built from other properties (${defined.value}), so it is not changed here.`,
      };
    }

    const hidden = hiddenUse(location, name);

    if (hidden) {
      return { reason: hidden };
    }

    return {
      target: {
        description: `the property ${name} in ${context.displayPath(location)}`,
        key: propertyKey(location, name),
        kind: 'property',
        location,
        name,
      },
    };
  }

  const entry = setting.entry;

  if (entry.source.kind === 'remote') {
    return {
      reason: `Its version is ${setting.via === 'managed' ? 'managed' : 'declared'} in the parent ${entry.source.coordinates}, which is outside the workspace, so it is not changed here.`,
    };
  }

  const location = entry.source.location;
  const document = context.documents.get(location);
  const dependency =
    document && entry.line !== undefined ? locatorAt(document, entry.line, 'version') : undefined;

  if (!dependency) {
    return {
      reason: `Its <version> in ${where(context, entry)} could not be told apart from another on the same line, so it is not changed here.`,
    };
  }

  const list = dependency.section === 'managed' ? "'s dependencyManagement" : '';
  const profile = dependency.profile === undefined ? '' : `, profile ${dependency.profile}`;

  return {
    target: {
      dependency,
      description: `the version of ${dependency.groupId}:${dependency.artifactId} in ${context.displayPath(location)}${list}${profile}`,
      key: locatorKey(location, dependency),
      kind: 'dependency',
      location,
    },
  };
}

/**
 * The places that set this declaration's version as written: the properties and the entry it is
 * set by, or, for a BOM's entry, the properties the BOM is imported at. For wording only (which
 * projects a change is confirmed as changing, see `affects`), never for holds: it can name too few,
 * missing a declaration reached through a BOM that is a workspace module, a BOM another BOM
 * imports, or a property set from another. Holds are checked by reading the workspace again with
 * the edit made (`holdCheck.ts`).
 */
export function touchedKeys(row: EffectiveDependency, context: PlacementContext): string[] {
  const setting = row.version;

  if (!setting) {
    return [];
  }

  const inWorkspace = (properties: readonly UsedProperty[]): string[] =>
    properties.flatMap((property) =>
      property.place?.source.kind === 'workspace'
        ? [propertyKey(property.place.source.location, property.name)]
        : [],
    );

  // A BOM's entry is set by the BOM, outside the workspace; what the workspace can change is the
  // version it is imported at, which moves every entry the BOM manages.
  if (setting.via === 'bom' && setting.bom) {
    return inWorkspace(setting.bom.properties ?? []);
  }

  if (setting.properties.length > 0) {
    return inWorkspace(setting.properties);
  }

  const entry = setting.entry;
  const document =
    entry.source.kind === 'workspace' ? context.documents.get(entry.source.location) : undefined;
  const locator =
    document && entry.line !== undefined ? locatorAt(document, entry.line, 'version') : undefined;

  return locator && entry.source.kind === 'workspace'
    ? [locatorKey(entry.source.location, locator)]
    : [];
}

/** Where removing this declaration goes: only a project's own, never one it inherits. */
export function placeRemoval(
  row: EffectiveDependency,
  context: PlacementContext,
): Placed<RemovalTarget> {
  const declared = row.declaredAt;

  if (row.inherited) {
    return {
      reason: `It is inherited from ${where(context, declared)}; remove it there, which changes every module that inherits it.`,
    };
  }

  const location = declared.source.kind === 'workspace' ? declared.source.location : undefined;
  const document = location === undefined ? undefined : context.documents.get(location);
  const dependency =
    document && declared.line !== undefined
      ? locatorAt(document, declared.line, 'element', ['dependencies'])
      : undefined;

  if (location === undefined || !dependency) {
    return {
      reason: `Its <dependency> in ${where(context, declared)} could not be told apart from another on the same line, so it is not removed here.`,
    };
  }

  return { target: { dependency, location } };
}

/**
 * Why changing the property would change more than the dependency versions the view lists: a use of
 * `${name}` anywhere else in a POM that inherits the definition (a plugin, a profile's property, the
 * build, a comment), which the editor cannot see the effect of. Undefined when there is none.
 */
export function findHiddenUse(
  location: string,
  name: string,
  context: PlacementContext,
): string | undefined {
  const reference = `\${${name}}`;

  for (const inheritor of context.inheritors(location)) {
    const text = context.texts.get(inheritor);

    if (text === undefined || !text.includes(reference)) {
      continue;
    }

    let allowed: readonly (readonly [number, number])[];

    try {
      allowed = dependencyVersionRanges(scanXml(text, 'pom.xml'));
    } catch {
      return `The property ${name} could not be checked for other uses in ${context.displayPath(inheritor)}, so it is not changed here.`;
    }

    for (let at = text.indexOf(reference); at !== -1; at = text.indexOf(reference, at + 1)) {
      if (!allowed.some(([start, end]) => at >= start && at + reference.length <= end)) {
        return `The property ${name} is also used in ${context.displayPath(inheritor)} line ${lineAt(text, at)}, outside a dependency's version, so changing it would change more than dependencies. Change it by hand.`;
      }
    }
  }

  return undefined;
}

/** The text of every `<version>` of a dependency in the lists the model reads, and only those. */
function dependencyVersionRanges(root: XmlElement): [number, number][] {
  const owners = [
    root,
    ...root.children
      .filter((child) => child.name === 'profiles')
      .flatMap((profiles) => profiles.children.filter((child) => child.name === 'profile')),
  ];
  const lists = owners.flatMap((owner) => [
    ...owner.children.filter((child) => child.name === 'dependencies'),
    ...owner.children
      .filter((child) => child.name === 'dependencyManagement')
      .flatMap((management) =>
        management.children.filter((child) => child.name === 'dependencies'),
      ),
  ]);

  return lists.flatMap((list) =>
    list.children
      .filter((child) => child.name === 'dependency')
      .flatMap((dependency) => dependency.children.filter((child) => child.name === 'version'))
      .map((version): [number, number] => [version.openTagEnd, version.closeTagStart]),
  );
}

function lineAt(text: string, offset: number): number {
  let line = 1;

  for (
    let index = text.indexOf('\n');
    index !== -1 && index < offset;
    index = text.indexOf('\n', index + 1)
  ) {
    line += 1;
  }

  return line;
}
