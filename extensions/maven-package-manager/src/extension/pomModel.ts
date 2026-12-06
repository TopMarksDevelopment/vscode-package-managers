import type { Expansion, UsedName } from './interpolation';
import { Interpolator } from './interpolation';
import type { CommandLine } from './mavenConfig';
import type { PomDependency, PomDocument, PomProfile } from './pomXml';

/**
 * Maven's model building, as far as dependencies need it, in the extension's own code: the parent
 * lineage, inheritance, interpolation in the project's own context, BOM imports and, for each
 * dependency, which version applies and where it was set. Every rule here was seen in Maven 3.9.11
 * (`docs/architecture/maven-manager.md`); a case the reader cannot decide is said, not guessed.
 */

/**
 * Where a POM was read from: a workspace file, or a repository (Maven Central, or one the user's
 * settings name) by coordinates, with the repository as messages name it.
 */
export type PomSource =
  | { readonly coordinates: string; readonly from?: string; readonly kind: 'remote' }
  | { readonly kind: 'workspace'; readonly location: string };

export interface Place {
  /** 1-based; absent when the value has no element of its own (an inherited `groupId`). */
  readonly line?: number;
  readonly source: PomSource;
}

export interface LoadedPom {
  readonly document: PomDocument;
  readonly source: PomSource;
}

export type ParentLookup =
  | { readonly kind: 'found'; readonly note?: string; readonly pom: LoadedPom }
  | { readonly kind: 'none' }
  | { readonly kind: 'unavailable'; readonly reason: string };

/** What the builder needs from the world: a POM's parent, and a BOM by its coordinates. */
export interface PomResolver {
  bom(
    groupId: string,
    artifactId: string,
    version: string,
  ): Promise<{ readonly pom: LoadedPom } | { readonly reason: string }>;
  parentOf(pom: LoadedPom): Promise<ParentLookup>;
}

export interface UsedProperty {
  readonly name: string;
  /** Where the name's value was set; absent when nothing read sets it. */
  readonly place?: Place;
}

export interface VersionSetting {
  /**
   * The BOM an imported entry came from, the import that brought it in, and the properties the
   * import's own `<version>` names: changing one of those moves everything the BOM manages.
   */
  readonly bom?: {
    readonly coordinates: string;
    readonly importedAt: Place;
    readonly properties?: readonly UsedProperty[];
  };
  /** The `<version>` element the version was taken from. */
  readonly entry: Place;
  /** Why the version could not be worked out, phrased; absent when `value` is set. */
  readonly problem?: string;
  /** The names the written version refers to directly, with where each was set. */
  readonly properties: readonly UsedProperty[];
  /** The version once every name in it is expanded; absent when one could not be. */
  readonly value?: string;
  /** Written in the dependency, managed by this project or a parent, or imported from a BOM. */
  readonly via: 'bom' | 'declared' | 'managed';
  /** The text of that `<version>` element. */
  readonly written: string;
}

export interface EffectiveDependency {
  readonly artifactId: string;
  readonly classifier?: string;
  /** The `<dependency>` element, in this POM or the ancestor that declares it. */
  readonly declaredAt: Place;
  readonly groupId: string;
  /** Declared by an ancestor and inherited, as Maven inherits `<dependencies>` (seen). */
  readonly inherited: boolean;
  readonly optional: boolean;
  /** Why the dependency has no version, phrased; absent when it has one. */
  readonly problem?: string;
  /** The profile that declares it, when one does. */
  readonly profile?: { readonly activation?: string; readonly id: string };
  readonly scope: string;
  readonly type: string;
  readonly version?: VersionSetting;
}

export interface ManagedEntry {
  readonly artifactId: string;
  readonly classifier?: string;
  readonly groupId: string;
  readonly scope?: string;
  readonly type: string;
  readonly version?: VersionSetting;
}

export type EffectiveModel =
  | {
      readonly artifactId?: string;
      readonly dependencies: readonly EffectiveDependency[];
      readonly groupId?: string;
      /**
       * Every workspace POM the model was read from: its lineage, each workspace BOM it imports,
       * and theirs in turn. What an edit to any other POM in the workspace does to it can be seen.
       */
      readonly consulted: readonly string[];
      readonly kind: 'built';
      readonly lineage: readonly PomSource[];
      readonly managed: ReadonlyMap<string, ManagedEntry>;
      /** What bears on reading the model: a parent or BOM that could not be read, phrased. */
      readonly notes: readonly string[];
      /**
       * Each parent or BOM the model needed and could not read (not there, a failure, offline, the
       * cap, a check that asks no repository), with why. What one would have set is not known.
       */
      readonly unreadable: readonly string[];
      readonly version?: string;
    }
  | { readonly kind: 'refused'; readonly reason: string };

/** At most this many parents above a POM; real ones have two or three. */
export const MAX_LINEAGE = 32;
/** At most this many BOMs imported inside each other. */
export const MAX_IMPORT_DEPTH = 16;

/** Prefixes of Java's own system properties, which Maven reads and this view never does. */
const JAVA_PROPERTY = /^(?:java|os|user|file|line|path|sun)\./u;

export function sourceKey(source: PomSource): string {
  return source.kind === 'workspace' ? `file:${source.location}` : `central:${source.coordinates}`;
}

/** Maven's management key: `groupId:artifactId:type:classifier` (seen). */
export function managementKey(
  groupId: string,
  artifactId: string,
  type: string,
  classifier: string | undefined,
): string {
  return `${groupId}:${artifactId}:${type}:${classifier ?? ''}`;
}

/**
 * Builds models for one refresh. BOMs and parents are shared between projects, so a BOM's model is
 * built once and every resolver answer is the resolver's to keep.
 */
export class ModelBuilder {
  private readonly boms = new Map<string, Promise<EffectiveModel>>();

  public constructor(private readonly resolver: PomResolver) {}

  /**
   * The project's model; with a profile, as if that profile alone were on. `commandLine` is the
   * `-D` properties of the project's `.mvn/maven.config`, which win over a POM's property of the
   * same name everywhere the model reaches: its parents and the BOMs it imports (seen).
   */
  public build(
    start: LoadedPom,
    profile?: PomProfile,
    commandLine?: CommandLine,
  ): Promise<EffectiveModel> {
    return this.buildModel(start, profile, [], commandLine);
  }

  private async buildModel(
    start: LoadedPom,
    profile: PomProfile | undefined,
    imports: readonly string[],
    commandLine: CommandLine | undefined,
  ): Promise<EffectiveModel> {
    const lineage = await this.lineage(start);

    if (lineage.kind === 'refused') {
      return lineage;
    }

    const notes = [...lineage.notes];
    const poms = lineage.poms;
    const interpolator = new Interpolator<Place>(contextLookup(start, poms, profile, commandLine));
    const expand = (text: string): Expansion<Place> => interpolator.expand(text);
    const missingParent = lineage.missingParent;
    const managed = new Map<string, ManagedEntry>();
    const importsToRead: { readonly dependency: PomDependency; readonly place: Place }[] = [];
    const consulted = new Set(
      poms.flatMap((pom) => (pom.source.kind === 'workspace' ? [pom.source.location] : [])),
    );
    const unreadable = new Set(missingParent === undefined ? [] : [missingParent]);

    // Inheritance merges management by key as written, the project's first (and, within one POM,
    // the first entry of a key, seen); interpolation follows, in the project's own context (seen).
    for (const { dependency, source } of mergeManaged(start, poms, profile)) {
      const groupId = expand(dependency.groupId ?? '').text;
      const artifactId = expand(dependency.artifactId ?? '').text;
      const type = expand(dependency.type ?? 'jar').text;
      const classifierText = dependency.classifier && expand(dependency.classifier).text;
      const classifier = classifierText ? classifierText : undefined;
      const scope = dependency.scope && expand(dependency.scope).text;
      const place: Place = { line: dependency.line, source };

      // Both are needed for an import: a `pom` without `import` scope, or the reverse, is ordinary
      // management, and Maven warns (seen).
      if (type === 'pom' && scope === 'import') {
        importsToRead.push({ dependency, place });
        continue;
      }

      const key = managementKey(groupId, artifactId, type, classifier);

      if (!managed.has(key)) {
        managed.set(key, {
          artifactId,
          groupId,
          type,
          ...(classifier ? { classifier } : {}),
          ...(scope ? { scope } : {}),
          ...(dependency.version === undefined
            ? {}
            : {
                version: setting(
                  'managed',
                  dependency.version,
                  { line: dependency.versionLine ?? dependency.line, source },
                  expand(dependency.version),
                  missingParent,
                ),
              }),
        });
      }
    }

    // Imports add what is not managed yet, BOM by BOM, so the first wins and anything the project
    // or its parents manage wins over every import (seen).
    for (const { dependency, place } of importsToRead) {
      const imported = await this.importBom(dependency, place, expand, imports, commandLine);

      for (const location of imported.consulted) {
        consulted.add(location);
      }

      if (imported.kind === 'refused') {
        notes.push(imported.reason);
        unreadable.add(imported.reason);
        continue;
      }

      for (const reason of imported.unreadable) {
        unreadable.add(reason);
      }

      for (const [key, entry] of imported.managed) {
        if (!managed.has(key)) {
          managed.set(key, entry);
        }
      }
    }

    const dependencies = mergeDependencies(start, poms, profile).map(
      ({ dependency, inherited, source }) =>
        effectiveDependency(
          dependency,
          inherited,
          source,
          managed,
          expand,
          missingParent,
          notes,
          profile,
        ),
    );
    const groupId = start.document.groupId ?? start.document.parent?.groupId;
    const artifactId = start.document.artifactId;
    const version = start.document.version ?? start.document.parent?.version;

    return {
      consulted: [...consulted],
      dependencies,
      kind: 'built',
      lineage: poms.map((pom) => pom.source),
      managed,
      notes,
      unreadable: [...unreadable],
      ...(artifactId === undefined ? {} : { artifactId }),
      ...(groupId === undefined ? {} : { groupId: expand(groupId).text }),
      ...(version === undefined ? {} : { version: expand(version).text }),
    };
  }

  /** The project, then each parent: from the workspace or, as data, from Maven Central. */
  private async lineage(start: LoadedPom): Promise<
    | {
        readonly kind: 'built';
        readonly missingParent?: string;
        readonly notes: readonly string[];
        readonly poms: readonly LoadedPom[];
      }
    | { readonly kind: 'refused'; readonly reason: string }
  > {
    const poms = [start];
    const notes: string[] = [];
    const seen = new Set([sourceKey(start.source)]);

    for (let current = start; ;) {
      const parent = await this.resolver.parentOf(current);

      if (parent.kind === 'none') {
        return { kind: 'built', notes, poms };
      }

      if (parent.kind === 'unavailable') {
        notes.push(parent.reason);
        return { kind: 'built', missingParent: parent.reason, notes, poms };
      }

      const key = sourceKey(parent.pom.source);

      if (seen.has(key)) {
        // Maven refuses the project: "The parents form a cycle" (seen).
        return {
          kind: 'refused',
          reason: `Its parents form a cycle (${[...poms, parent.pom].map((pom) => describeSource(pom.source)).join(' → ')}), which Maven refuses.`,
        };
      }

      if (poms.length > MAX_LINEAGE) {
        return {
          kind: 'refused',
          reason: `It has more than ${MAX_LINEAGE} parents above it, more than are read.`,
        };
      }

      if (parent.note) {
        notes.push(parent.note);
      }

      seen.add(key);
      poms.push(parent.pom);
      current = parent.pom;
    }
  }

  private async importBom(
    dependency: PomDependency,
    place: Place,
    expand: (text: string) => Expansion<Place>,
    imports: readonly string[],
    commandLine: CommandLine | undefined,
  ): Promise<
    | {
        readonly consulted: readonly string[];
        readonly kind: 'refused';
        readonly reason: string;
      }
    | {
        readonly consulted: readonly string[];
        readonly kind: 'read';
        readonly managed: ReadonlyMap<string, ManagedEntry>;
        readonly unreadable: readonly string[];
      }
  > {
    const groupId = expand(dependency.groupId ?? '');
    const artifactId = expand(dependency.artifactId ?? '');
    const version = expand(dependency.version ?? '');
    const named = `${groupId.text}:${artifactId.text}`;

    if (!groupId.resolved || !artifactId.resolved || !version.resolved || !dependency.version) {
      return {
        consulted: [],
        kind: 'refused',
        reason: `The BOM ${named} is not read: its coordinates could not be worked out (${version.text || 'no version'}).`,
      };
    }

    const coordinates = `${named}:${version.text}`;

    if (imports.includes(coordinates)) {
      return {
        consulted: [],
        kind: 'refused',
        reason: `The BOM ${coordinates} imports itself through ${imports.join(' → ')}, so it is read once.`,
      };
    }

    if (imports.length >= MAX_IMPORT_DEPTH) {
      return {
        consulted: [],
        kind: 'refused',
        reason: `The BOM ${coordinates} is more than ${MAX_IMPORT_DEPTH} imports deep, more than are read.`,
      };
    }

    const found = await this.resolver.bom(groupId.text, artifactId.text, version.text);

    if ('reason' in found) {
      return {
        consulted: [],
        kind: 'refused',
        reason: `The BOM ${coordinates} could not be read: ${found.reason}`,
      };
    }

    // A BOM's model depends on the command line it is built with, so it is kept by both.
    const key = `${sourceKey(found.pom.source)}|${commandLine?.location ?? ''}`;
    let model = this.boms.get(key);

    if (!model) {
      // A BOM is a project of its own, built in its own context (seen), with the command line's
      // properties, which reach it as they reach every model of the build (seen).
      model = this.buildModel(found.pom, undefined, [...imports, coordinates], commandLine);
      this.boms.set(key, model);
    }

    const built = await model;
    const here = found.pom.source.kind === 'workspace' ? [found.pom.source.location] : [];

    if (built.kind === 'refused') {
      return {
        consulted: here,
        kind: 'refused',
        reason: `The BOM ${coordinates} could not be read: ${built.reason}`,
      };
    }

    const entries = new Map<string, ManagedEntry>();

    for (const [entryKey, entry] of built.managed) {
      entries.set(
        entryKey,
        entry.version && !entry.version.bom
          ? {
              ...entry,
              version: {
                ...entry.version,
                bom: { coordinates, importedAt: place, properties: version.used.map(usedProperty) },
                via: 'bom',
              },
            }
          : entry,
      );
    }

    return {
      consulted: [...here, ...built.consulted],
      kind: 'read',
      managed: entries,
      unreadable: built.unreadable,
    };
  }
}

export function describeSource(source: PomSource): string {
  return source.kind === 'remote' ? source.coordinates : source.location;
}

/**
 * The values `${…}` can name, in the project's own context: its coordinates and its parent's (with
 * the `pom.` and bare forms Maven still reads, seen), then the properties of the lineage, nearest
 * first, a profile's over them, and the `-D` lines of `.mvn/maven.config` over those (seen). Nothing
 * from the environment or Java: a POM property of such a name is used, as Maven uses it (seen), and
 * otherwise the name is missing.
 */
function contextLookup(
  start: LoadedPom,
  poms: readonly LoadedPom[],
  profile: PomProfile | undefined,
  commandLine: CommandLine | undefined,
): (name: string) => { readonly origin: Place; readonly value: string } | undefined {
  const document = start.document;
  const at = (line: number | undefined): Place =>
    line === undefined ? { source: start.source } : { line, source: start.source };
  const model = new Map<string, { readonly origin: Place; readonly value: string }>();
  const field = (names: readonly string[], value: string | undefined, line?: number): void => {
    if (value !== undefined) {
      for (const name of names) {
        model.set(name, { origin: at(line), value });
      }
    }
  };

  field(
    ['project.groupId', 'pom.groupId', 'groupId'],
    document.groupId ?? document.parent?.groupId,
  );
  field(['project.artifactId', 'pom.artifactId', 'artifactId'], document.artifactId);
  field(
    ['project.version', 'pom.version', 'version'],
    document.version ?? document.parent?.version,
    document.version === undefined ? document.parent?.line : document.versionLine,
  );
  field(['project.parent.groupId'], document.parent?.groupId, document.parent?.line);
  field(['project.parent.artifactId'], document.parent?.artifactId, document.parent?.line);
  field(['project.parent.version'], document.parent?.version, document.parent?.line);

  return (name) => {
    const fromModel = model.get(name);

    if (fromModel) {
      return fromModel;
    }

    const fromCommandLine = commandLine?.properties.get(name);

    if (fromCommandLine) {
      return {
        origin: {
          line: fromCommandLine.line,
          source: { kind: 'workspace', location: commandLine?.location ?? '' },
        },
        value: fromCommandLine.value,
      };
    }

    const fromProfile = profile?.properties.get(name);

    if (fromProfile) {
      return { origin: at(fromProfile.line), value: fromProfile.value };
    }

    for (const pom of poms) {
      const property = pom.document.properties.get(name);

      if (property) {
        return { origin: { line: property.line, source: pom.source }, value: property.value };
      }
    }

    return undefined;
  };
}

function rawKey(dependency: PomDependency): string {
  return managementKey(
    dependency.groupId ?? '',
    dependency.artifactId ?? '',
    dependency.type ?? 'jar',
    dependency.classifier,
  );
}

function mergeManaged(
  start: LoadedPom,
  poms: readonly LoadedPom[],
  profile: PomProfile | undefined,
): { readonly dependency: PomDependency; readonly source: PomSource }[] {
  const seen = new Set<string>();
  const merged: { readonly dependency: PomDependency; readonly source: PomSource }[] = [];
  const take = (dependencies: readonly PomDependency[], source: PomSource): void => {
    for (const dependency of dependencies) {
      const key = rawKey(dependency);

      if (!seen.has(key)) {
        seen.add(key);
        merged.push({ dependency, source });
      }
    }
  };

  if (profile) {
    take(profile.managed, start.source);
  }

  for (const pom of poms) {
    take(pom.document.managed, pom.source);
  }

  return merged;
}

/**
 * The project's own dependencies (the last declaration of a key wins, seen), then each ancestor's
 * whose key is not there yet. With a profile, that profile's dependencies alone.
 */
function mergeDependencies(
  start: LoadedPom,
  poms: readonly LoadedPom[],
  profile: PomProfile | undefined,
): {
  readonly dependency: PomDependency;
  readonly inherited: boolean;
  readonly source: PomSource;
}[] {
  const merged = new Map<
    string,
    { readonly dependency: PomDependency; readonly inherited: boolean; readonly source: PomSource }
  >();
  const own = profile ? profile.dependencies : start.document.dependencies;

  for (const dependency of own) {
    merged.set(rawKey(dependency), { dependency, inherited: false, source: start.source });
  }

  if (!profile) {
    for (const pom of poms.slice(1)) {
      const declared = new Map<string, PomDependency>();

      for (const dependency of pom.document.dependencies) {
        declared.set(rawKey(dependency), dependency);
      }

      for (const [key, dependency] of declared) {
        if (!merged.has(key)) {
          merged.set(key, { dependency, inherited: true, source: pom.source });
        }
      }
    }
  }

  return [...merged.values()];
}

function effectiveDependency(
  dependency: PomDependency,
  inherited: boolean,
  source: PomSource,
  managed: ReadonlyMap<string, ManagedEntry>,
  expand: (text: string) => Expansion<Place>,
  missingParent: string | undefined,
  notes: readonly string[],
  profile: PomProfile | undefined,
): EffectiveDependency {
  const groupId = expand(dependency.groupId ?? '').text;
  const artifactId = expand(dependency.artifactId ?? '').text;
  const type = expand(dependency.type ?? 'jar').text;
  const classifierText = dependency.classifier && expand(dependency.classifier).text;
  const classifier = classifierText ? classifierText : undefined;
  const entry = managed.get(managementKey(groupId, artifactId, type, classifier));
  const scope = (dependency.scope && expand(dependency.scope).text) || entry?.scope || 'compile';
  const version =
    dependency.version === undefined
      ? entry?.version
      : setting(
          'declared',
          dependency.version,
          { line: dependency.versionLine ?? dependency.line, source },
          expand(dependency.version),
          missingParent,
        );
  const problem = version
    ? undefined
    : entry
      ? 'Its managed entry has no version, so Maven would refuse the build.'
      : noVersion(notes);

  return {
    artifactId,
    declaredAt: { line: dependency.line, source },
    groupId,
    inherited,
    optional: dependency.optional === 'true',
    scope,
    type,
    ...(classifier ? { classifier } : {}),
    ...(problem ? { problem } : {}),
    ...(profile
      ? {
          profile: {
            id: profile.id ?? 'with no id',
            ...(profile.activation ? { activation: profile.activation } : {}),
          },
        }
      : {}),
    ...(version ? { version } : {}),
  };
}

function noVersion(notes: readonly string[]): string {
  return notes.length > 0
    ? `No version is written for it or managed in what could be read. ${notes[0] ?? ''}`
    : 'No version is written for it or managed anywhere, so Maven would refuse the build ("version is missing").';
}

function setting(
  via: VersionSetting['via'],
  written: string,
  entry: Place,
  expansion: Expansion<Place>,
  missingParent: string | undefined,
): VersionSetting {
  const properties = expansion.used.map(usedProperty);

  if (expansion.resolved && expansion.text.length > 0) {
    return { entry, properties, value: expansion.text, via, written };
  }

  return {
    entry,
    problem: unresolvedReason(expansion, missingParent),
    properties,
    via,
    written,
  };
}

function usedProperty(used: UsedName<Place>): UsedProperty {
  return used.origin ? { name: used.name, place: used.origin } : { name: used.name };
}

/** Why a version could not be worked out, in the order a reader would want to know. */
function unresolvedReason(expansion: Expansion<Place>, missingParent: string | undefined): string {
  if (expansion.cycle) {
    return `The properties ${expansion.cycle.join(', ')} refer to each other, which Maven refuses.`;
  }

  if (expansion.tooLong || expansion.tooDeep) {
    return 'Its properties expand further than is read.';
  }

  if (expansion.text.length === 0) {
    return 'Its version is empty.';
  }

  const names = expansion.missing;
  const quoted = names.map((name) => `\${${name}}`).join(', ');
  const outside = names.every((name) => name.startsWith('env.'))
    ? ' The environment is never read for a version.'
    : names.every((name) => JAVA_PROPERTY.test(name))
      ? " Java's system properties are never read for a version."
      : ' It may be set on the command line or in a settings profile, which are not read.';

  return missingParent
    ? `${quoted} is not set in the POMs that could be read, and a parent could not be: ${missingParent}`
    : `${quoted} is not set in any POM read.${outside}`;
}
