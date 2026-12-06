import type {
  InstalledPackage,
  PackageInstall,
  PomPlace,
  ProjectSummary,
  VersionOrigin,
} from '../shared/model';
import type { RepositoryPoms } from './repositoryPoms';
import type { WorkspaceFiles } from './files';
import { relativeSegments } from './files';
import { groupInstalls } from './installedPackages';
import type { CommandLine } from './mavenConfig';
import { MavenConfigs } from './mavenConfig';
import type {
  ChangeIndex,
  PlacementContext,
  ProjectEdits,
  RemovalTarget,
  VersionTarget,
} from './placement';
import { findHiddenUse, installKey, placeRemoval, placeVersion, touchedKeys } from './placement';
import type { EffectiveDependency, Place, VersionSetting } from './pomModel';
import { ModelBuilder } from './pomModel';
import type { WorkspacePom } from './pomResolver';
import { RemotePoms, WorkspacePomResolver } from './pomResolver';
import type { PomProfile } from './pomXml';
import { MAX_POM_CHARACTERS, readPom } from './pomXml';
import type { MavenSettings } from './userSettings';

/** At most this many POMs are read, as the Go manager reads at most 1,000 `go.mod` files. */
export const MAX_PROJECTS = 1_000;

export interface DiscoveryOptions {
  readonly central: RepositoryPoms;
  /** The user's own Maven settings: whether any repository may be asked at all. */
  readonly settings: Pick<MavenSettings, 'blocked'>;
  /**
   * For a hold check, which reads the workspace many times over: the POMs already parsed, by
   * location, each reused while its text is the same; and one set of remote answers for every read.
   */
  /**
   * For a hold check: build the models of these projects alone. The rest are still read, for
   * their parents and BOMs, but list no declarations.
   */
  readonly only?: ReadonlySet<string>;
  readonly reuse?: {
    readonly parsed: Map<string, { readonly pom: WorkspacePom; readonly text: string }>;
    readonly remote: RemotePoms;
  };
}

export interface Discovery {
  /** Where each declaration's changes go; host-only, never posted to the webview. */
  readonly changes: ChangeIndex;
  readonly packages: readonly InstalledPackage[];
  readonly projects: readonly ProjectSummary[];
  /** Every workspace POM read, which is all that Open may open. */
  readonly readable: ReadonlySet<string>;
  /** For the Sources tab: how many POMs declare repositories, which are never asked. */
  readonly repositoryDeclarations: number;
  /** For the Sources tab: how many `.mvn/maven.config` files name a settings file, never read. */
  readonly settingsNamed: number;
  readonly warnings: readonly string[];
}

/**
 * Reads every `pom.xml` in the workspace, builds each one's model and phrases, for every dependency,
 * where its version was set. Reading runs nothing: POMs are text, and a remote parent or BOM is a
 * download from Maven Central, as data.
 */
export async function discoverProjects(
  files: WorkspaceFiles,
  options: DiscoveryOptions,
): Promise<Discovery> {
  const all = await files.findPoms(MAX_PROJECTS + 1);
  const projectFolders = new Set(all.map(folderOf));
  const found = all.filter((location) => !isUnderSourceFolder(location, projectFolders));
  const warnings =
    found.length > MAX_PROJECTS
      ? [
          `More than ${MAX_PROJECTS} pom.xml files were found; only the first ${MAX_PROJECTS} are read.`,
        ]
      : [];
  const locations = found
    .slice(0, MAX_PROJECTS)
    .sort((left, right) => files.displayPath(left).localeCompare(files.displayPath(right)));
  const workspace = new Map<string, WorkspacePom>();
  const texts = new Map<string, string>();

  await Promise.all(
    locations.map(async (location) => {
      const read = await readWorkspacePom(files, location, options.reuse?.parsed);
      workspace.set(location, read.pom);

      if (read.text !== undefined && 'document' in read.pom) {
        texts.set(location, read.text);
      }
    }),
  );

  const builder = new ModelBuilder(
    new WorkspacePomResolver(
      files,
      workspace,
      options.reuse?.remote ?? new RemotePoms(options.central, options.settings.blocked),
    ),
  );
  const configs = new MavenConfigs(files);
  const aggregators = await findAggregators(files, locations, workspace);
  const placeOf = (place: Place): PomPlace => phrasePlace(files, place);
  const records: {
    readonly install: PackageInstall & { readonly artifactId: string; readonly groupId: string };
    readonly row: EffectiveDependency;
  }[] = [];
  const lineages = new Map<string, readonly string[]>();
  const consulted = new Map<string, readonly string[]>();
  const unreadable = new Map<string, readonly string[]>();
  const projectEdits = new Map<string, ProjectEdits>();
  const settingsNamed = new Set<string>();
  const projects = await Promise.all(
    locations.map(async (location): Promise<ProjectSummary> => {
      const pom = workspace.get(location);
      const relativePath = files.displayPath(location);
      const fallbackName = relativePath.split('/').slice(-2, -1)[0] ?? relativePath;
      const aggregator = aggregators.of.get(location);
      const base = {
        notes: aggregators.notes.get(location) ?? [],
        relativePath,
        uri: location,
        ...(aggregator ? { aggregator } : {}),
      };

      if (!pom || !('document' in pom)) {
        return {
          ...base,
          name: fallbackName,
          packaging: 'jar',
          problem: pom?.reason ?? 'It could not be read.',
        };
      }

      const document = pom.document;
      const name = document.artifactId ?? fallbackName;
      const packaging = document.packaging ?? 'jar';

      if (options.only && !options.only.has(location)) {
        return { ...base, name, packaging };
      }

      const commandLine = await configs.of(location);

      if (commandLine?.namesSettings) {
        settingsNamed.add(commandLine.location);
      }

      const model = await builder.build(pom, undefined, commandLine);

      if (model.kind === 'refused') {
        return { ...base, name, packaging, problem: model.reason };
      }

      lineages.set(
        location,
        model.lineage.flatMap((source) => (source.kind === 'workspace' ? [source.location] : [])),
      );
      projectEdits.set(location, { location, managed: model.managed });
      const rows = [...model.dependencies];
      const read = new Set([location, ...model.consulted]);
      const missing = new Set(model.unreadable);

      for (const profile of document.profiles) {
        const variant = await builder.build(pom, profile, commandLine);

        if (variant.kind === 'built') {
          rows.push(...variant.dependencies);

          for (const consultedLocation of variant.consulted) {
            read.add(consultedLocation);
          }

          for (const reason of variant.unreadable) {
            missing.add(reason);
          }
        }
      }

      consulted.set(location, [...read]);

      if (missing.size > 0) {
        unreadable.set(location, [...missing].sort());
      }

      for (const row of rows) {
        records.push({
          install: toInstall(
            row,
            { name, uri: location },
            placeOf,
            profileOf(row, document.profiles),
          ),
          row,
        });
      }

      return {
        ...base,
        name,
        notes: [
          ...base.notes,
          ...(commandLine ? [describeCommandLine(files, commandLine)] : []),
          ...model.notes,
        ],
        packaging,
        ...(model.groupId && model.version
          ? { coordinates: `${model.groupId}:${name}:${model.version}` }
          : {}),
      };
    }),
  );

  const placed = placeAll(records, {
    displayPath: (location) => files.displayPath(location),
    documents: new Map(
      [...workspace].flatMap(([location, pom]) =>
        'document' in pom ? [[location, pom.document] as const] : [],
      ),
    ),
    inheritors: (location) =>
      [...lineages].flatMap(([project, lineage]) => (lineage.includes(location) ? [project] : [])),
    texts,
  });

  return {
    changes: { ...placed.changes, consulted, projects: projectEdits, texts, unreadable },
    packages: groupInstalls(placed.installs),
    projects,
    readable: readableFiles(placed.installs, projects),
    repositoryDeclarations: [...workspace.values()].filter(
      (pom) => 'document' in pom && pom.document.declaresRepositories,
    ).length,
    settingsNamed: settingsNamed.size,
    warnings,
  };
}

/**
 * Where each declaration's version change and removal go, and, for each version edit, every project
 * it changes: a property or a managed entry is shared by every declaration set by it.
 */
function placeAll(
  records: readonly {
    readonly install: PackageInstall & { readonly artifactId: string; readonly groupId: string };
    readonly row: EffectiveDependency;
  }[],
  context: PlacementContext,
): {
  readonly changes: Pick<ChangeIndex, 'removals' | 'versions'>;
  readonly installs: (PackageInstall & { readonly artifactId: string; readonly groupId: string })[];
} {
  const hidden = new Map<string, string | undefined>();
  const hiddenUse = (location: string, name: string): string | undefined => {
    const key = `${location}#${name}`;

    if (!hidden.has(key)) {
      hidden.set(key, findHiddenUse(location, name, context));
    }

    return hidden.get(key);
  };
  const touchedBy = new Map<string, Map<string, string>>();

  for (const { install, row } of records) {
    for (const key of touchedKeys(row, context)) {
      const projects = touchedBy.get(key) ?? new Map<string, string>();
      projects.set(install.projectUri, install.projectName);
      touchedBy.set(key, projects);
    }
  }

  const versions = new Map<string, VersionTarget>();
  const removals = new Map<string, RemovalTarget>();
  const installs = records.map(({ install, row }) => {
    const key = installKey(`${install.groupId}:${install.artifactId}`, install);
    const version = placeVersion(row, context, hiddenUse);
    const removal = placeRemoval(row, context);
    let shared: Partial<PackageInstall>;

    if ('target' in version) {
      const affects = [...(touchedBy.get(version.target.key) ?? new Map<string, string>())]
        .map(([projectUri, projectName]) => ({ projectName, projectUri }))
        .sort((left, right) => left.projectName.localeCompare(right.projectName));

      versions.set(key, { ...version.target, affects });
      shared = {
        sharedWith: affects
          .filter((project) => project.projectUri !== install.projectUri)
          .map((project) => project.projectName),
      };
    } else {
      shared = { changeBlockedReason: version.reason };
    }

    if ('target' in removal) {
      removals.set(key, removal.target);
    }

    return {
      ...install,
      ...shared,
      ...('reason' in removal ? { removeBlockedReason: removal.reason } : {}),
    };
  });

  return { changes: { removals, versions }, installs };
}

async function readWorkspacePom(
  files: WorkspaceFiles,
  location: string,
  parsed?: Map<string, { readonly pom: WorkspacePom; readonly text: string }>,
): Promise<{ readonly pom: WorkspacePom; readonly text?: string }> {
  // The search can follow a link out of the workspace; a POM reached that way is not read.
  if (!(await files.isReadable(location))) {
    return {
      pom: {
        location,
        reason: 'It is a link, or in a folder that leads outside the workspace, so it is not read.',
      },
    };
  }

  const text = await files.readText(location, MAX_POM_CHARACTERS + 1);

  if (text === undefined) {
    return { pom: { location, reason: 'It could not be read.' } };
  }

  const kept = parsed?.get(location);

  if (kept?.text === text) {
    return 'document' in kept.pom ? { pom: kept.pom, text } : { pom: kept.pom };
  }

  const read = readPom(text);
  const pom: WorkspacePom = read.ok
    ? { document: read.pom, source: { kind: 'workspace', location } }
    : { location, reason: read.reason };

  // The first text read for a place is kept: the one on disk, which most reads will see again.
  if (parsed && !parsed.has(location)) {
    parsed.set(location, { pom, text });
  }

  return 'document' in pom ? { pom, text } : { pom };
}

/**
 * Maven keeps sources under `src/`, and the POMs below a project's `src/` (`src/it/…`,
 * `src/test/resources/…`) are test inputs, not projects.
 */
function isUnderSourceFolder(location: string, projectFolders: ReadonlySet<string>): boolean {
  for (let folder = folderOf(location); folder.includes('/'); folder = folderOf(folder)) {
    const parent = folderOf(folder);

    if (folder.endsWith('/src') && projectFolders.has(parent)) {
      return true;
    }
  }

  return false;
}

function folderOf(location: string): string {
  return location.slice(0, Math.max(location.lastIndexOf('/'), 0));
}

/**
 * Which aggregator lists each POM as a module, and what is wrong with each module list. A module is
 * not a way to find a POM (every one is found), so it is only checked: one that leaves the
 * workspace is named and never read.
 */
async function findAggregators(
  files: WorkspaceFiles,
  locations: readonly string[],
  workspace: ReadonlyMap<string, WorkspacePom>,
): Promise<{ readonly notes: Map<string, string[]>; readonly of: Map<string, string> }> {
  const of = new Map<string, string>();
  const notes = new Map<string, string[]>();

  for (const location of locations) {
    const pom = workspace.get(location);

    if (!pom || !('document' in pom)) {
      continue;
    }

    const own: string[] = [];

    for (const module of pom.document.modules) {
      const relative = relativeSegments(module);
      const target =
        relative === undefined
          ? undefined
          : files.join(
              location,
              /\.xml$/iu.test(relative) ? relative : `${relative.replace(/\/+$/u, '')}/pom.xml`,
            );

      if (target === undefined || !(await files.isReadable(target))) {
        own.push(`Its module ${module} is not read: it leads outside the workspace.`);
      } else if (!workspace.has(target)) {
        own.push(`Its module ${module} has no pom.xml.`);
      } else if (!of.has(target)) {
        of.set(target, pom.document.artifactId ?? files.displayPath(location));
      }
    }

    if (own.length > 0) {
      notes.set(location, own);
    }
  }

  return { notes, of };
}

/** What was read of a `.mvn/maven.config`, and what was left, so a version it sets is never a surprise. */
function describeCommandLine(files: WorkspaceFiles, commandLine: CommandLine): string {
  const name = files.displayPath(commandLine.location);

  if (commandLine.problem) {
    return `${name}: ${commandLine.problem}`;
  }

  const count = commandLine.properties.size;
  const left =
    commandLine.other > 0
      ? ` ${commandLine.other} other ${commandLine.other === 1 ? 'argument is' : 'arguments are'} not read.`
      : '';

  return `${name} sets ${count} ${count === 1 ? 'property' : 'properties'} with -D, which Maven applies over the POMs' own.${left}`;
}

function phrasePlace(files: WorkspaceFiles, place: Place): PomPlace {
  const line = place.line === undefined ? {} : { line: place.line };

  return place.source.kind === 'remote'
    ? { label: place.source.coordinates, ...line }
    : { label: files.displayPath(place.source.location), uri: place.source.location, ...line };
}

function profileOf(row: EffectiveDependency, profiles: readonly PomProfile[]): string | undefined {
  if (!row.profile) {
    return undefined;
  }

  const activation =
    row.profile.activation ??
    profiles.find((profile) => profile.id === row.profile?.id)?.activation ??
    'activation not decided here';

  return `in profile ${row.profile.id} (${activation})`;
}

function toInstall(
  row: EffectiveDependency,
  project: { readonly name: string; readonly uri: string },
  placeOf: (place: Place) => PomPlace,
  profile: string | undefined,
): PackageInstall & { readonly artifactId: string; readonly groupId: string } {
  const setting = row.version;
  const problem = row.problem ?? setting?.problem;
  const version = setting?.value;

  return {
    artifactId: row.artifactId,
    declaredAt: placeOf(row.declaredAt),
    groupId: row.groupId,
    optional: row.optional,
    origin: describeOrigin(setting, problem, placeOf),
    projectName: project.name,
    projectUri: project.uri,
    scope: row.scope,
    vulnerabilities: [],
    ...(row.classifier ? { classifier: row.classifier } : {}),
    ...(row.inherited ? { inheritedFrom: placeOf(row.declaredAt) } : {}),
    ...(problem && !version ? { problem } : {}),
    ...(profile ? { profile } : {}),
    ...(row.type === 'jar' ? {} : { type: row.type }),
    ...(version ? { version } : {}),
    ...(setting && setting.written !== version ? { written: setting.written } : {}),
  };
}

/**
 * Where a version was set, phrased, and the one place a change would go: the property's definition
 * when a property sets it, otherwise the `<version>` element (for a BOM, its import).
 */
function describeOrigin(
  setting: VersionSetting | undefined,
  problem: string | undefined,
  placeOf: (place: Place) => PomPlace,
): VersionOrigin {
  if (!setting || setting.value === undefined) {
    return { kind: 'unknown', summary: problem ?? 'Not known.' };
  }

  const at = (place: Place): string => {
    const phrased = placeOf(place);
    return phrased.line === undefined ? phrased.label : `${phrased.label} line ${phrased.line}`;
  };
  const set = setting.properties.filter((property) => property.place !== undefined);
  const byProperty =
    set.length > 0
      ? `${set.length > 1 ? 'properties' : 'property'} ${set.map((property) => property.name).join(', ')}, set in ${at(set[0]?.place ?? setting.entry)}`
      : undefined;
  const propertyPlace = set[0]?.place;

  if (setting.via === 'bom' && setting.bom) {
    return {
      kind: 'bom',
      place: placeOf(setting.bom.importedAt),
      summary: `BOM ${setting.bom.coordinates}, imported in ${at(setting.bom.importedAt)}`,
    };
  }

  if (setting.via === 'managed') {
    const where =
      setting.entry.source.kind === 'remote'
        ? `the parent ${setting.entry.source.coordinates} (from ${setting.entry.source.from ?? 'Maven Central'})`
        : at(setting.entry);

    return {
      kind: 'managed',
      place: placeOf(propertyPlace ?? setting.entry),
      summary: `Managed in ${where}${byProperty ? `, by ${byProperty}` : ''}`,
    };
  }

  return byProperty && propertyPlace
    ? { kind: 'property', place: placeOf(propertyPlace), summary: capitalise(byProperty) }
    : {
        kind: 'literal',
        place: placeOf(setting.entry),
        summary: `Written in ${at(setting.entry)}`,
      };
}

function capitalise(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** The workspace POMs that were read and that the view names, which are all Open may show. */
function readableFiles(
  installs: readonly PackageInstall[],
  projects: readonly ProjectSummary[],
): Set<string> {
  const uris = installs.flatMap((install) =>
    [install.declaredAt, install.origin.place, install.inheritedFrom].flatMap((place) =>
      place?.uri ? [place.uri] : [],
    ),
  );

  return new Set([
    ...uris,
    ...projects.flatMap((project) => (project.problem === undefined ? [project.uri] : [])),
  ]);
}
