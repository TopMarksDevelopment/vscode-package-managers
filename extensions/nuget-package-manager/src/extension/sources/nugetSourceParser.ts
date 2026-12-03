import { XMLParser, XMLValidator } from 'fast-xml-parser';

import type { NugetSource } from '../../shared/model';
import { unchangeableName } from './dotnetArguments';

export interface WorkspaceSourceContext {
  readonly name: string;
  readonly uri: string;
}

export interface ListedSource {
  readonly enabled: boolean;
  readonly location: string;
  readonly name: string;
}

export interface NugetConfigFile {
  readonly path: string;
  readonly xml: string;
}

interface ConfigEntry {
  readonly key: string;
  readonly value: string;
}

interface ConfigSection {
  readonly clears: boolean;
  /** Entries that survive the file's own last `<clear />`, in document order. */
  readonly entries: readonly ConfigEntry[];
}

interface ParsedConfig {
  readonly disabledPackageSources: ConfigSection;
  readonly packageSources: ConfigSection;
  readonly path: string;
}

type OrderedNode = Record<string, unknown>;

const orderedParser = new XMLParser({
  attributeNamePrefix: '',
  ignoreAttributes: false,
  parseAttributeValue: false,
  parseTagValue: false,
  preserveOrder: true,
  trimValues: true,
});

export function parseDetailedNugetSources(output: string): ListedSource[] {
  const lines = output.split(/\r?\n/u);
  const sources: ListedSource[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const heading = readHeading(lines[index] ?? '');

    if (!heading) {
      continue;
    }

    const location = lines[index + 1]?.trim();

    if (!location) {
      continue;
    }

    sources.push({ enabled: heading.enabled, location, name: heading.name });
    index += 1;
  }

  return sources;
}

const HEADING_START = /^\s*\d+\.\s+/u;
const HEADING_STATES = [
  ['[Enabled]', true],
  ['[Disabled]', false],
] as const;

/**
 * `  1.  name  [Enabled]`. Read from the two ends rather than with one pattern: a name is whatever
 * the repository's `NuGet.Config` calls the source, and a pattern that finds where it ends by
 * trying each place takes the cube of its length when it has a long run of white space to try.
 */
function readHeading(line: string): { enabled: boolean; name: string } | undefined {
  const start = HEADING_START.exec(line);

  if (!start) {
    return undefined;
  }

  const rest = line.slice(start[0].length).trimEnd();

  for (const [state, enabled] of HEADING_STATES) {
    if (rest.endsWith(state)) {
      const before = rest.slice(0, -state.length);
      const name = before.trimEnd();

      // The state is its own word, and a name is not nothing.
      return name !== '' && name.length < before.length ? { enabled, name } : undefined;
    }
  }

  return undefined;
}

/** Reads `dotnet nuget config paths` output: one configuration file per line, nearest first. */
export function parseNugetConfigPaths(output: string): string[] {
  return output
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && /\.config$/iu.test(line));
}

export function parseNugetConfigSourceNames(xml: string): Set<string> {
  return new Set(
    parseConfig({ path: '', xml }).packageSources.entries.map((entry) => entry.key.toLowerCase()),
  );
}

/**
 * Attributes each effective source to the configuration file that declares it and the one that
 * disables it. Configurations are ordered nearest first, and a `<clear />` hides every farther
 * file for that section, matching NuGet's merge rules. Only sources declared in the workspace
 * configuration can be changed, because the CLI writes to that file alone.
 */
export function resolveSourceProvenance(
  listed: readonly ListedSource[],
  configs: readonly NugetConfigFile[],
  workspaceConfigPath: string | undefined,
  workspaceFolder: WorkspaceSourceContext,
  samePath: (left: string, right: string) => boolean,
): NugetSource[] {
  const parsed = configs.flatMap((config) => {
    try {
      return [parseConfig(config)];
    } catch {
      return [];
    }
  });

  return listed.map((source) => {
    const declarations = findDeclarations(parsed, 'packageSources', (key) =>
      sameSourceName(key, source.name),
    );
    const declaredIn = declarations[0]?.path;
    const disabledIn = source.enabled
      ? undefined
      : findDeclarations(
          parsed,
          'disabledPackageSources',
          (key, value) => key === source.name && value.toLowerCase() === 'true',
        )[0]?.path;
    const provenance =
      declaredIn === undefined
        ? 'unknown'
        : workspaceConfigPath && samePath(declaredIn, workspaceConfigPath)
          ? 'workspace'
          : 'inherited';
    const disabledByWorkspace =
      disabledIn !== undefined &&
      workspaceConfigPath !== undefined &&
      samePath(disabledIn, workspaceConfigPath);
    const unchangeable = provenance === 'workspace' ? unchangeableName(source.name) : undefined;
    const canToggle =
      provenance === 'workspace' && !unchangeable && (source.enabled || disabledByWorkspace);
    const actionBlockedReason =
      unchangeable ??
      (provenance === 'unknown'
        ? 'The configuration file that declares this source could not be determined.'
        : provenance === 'inherited'
          ? `Declared in ${declaredIn}; change it in that file.`
          : !canToggle && disabledIn
            ? `Disabled by ${disabledIn}; enable it in that file.`
            : undefined);
    const shadowedDeclaration = provenance === 'workspace' ? declarations[1]?.path : undefined;

    return {
      canRemove: provenance === 'workspace' && !unchangeable,
      canToggle,
      enabled: source.enabled,
      location: source.location,
      name: source.name,
      provenance,
      workspaceFolder: workspaceFolder.name,
      workspaceFolderUri: workspaceFolder.uri,
      ...(actionBlockedReason ? { actionBlockedReason } : {}),
      ...(declaredIn ? { declaredIn } : {}),
      ...(disabledIn ? { disabledIn } : {}),
      ...(shadowedDeclaration ? { shadowedDeclaration } : {}),
    };
  });
}

function findDeclarations(
  configs: readonly ParsedConfig[],
  section: 'disabledPackageSources' | 'packageSources',
  matches: (key: string, value: string) => boolean,
): ParsedConfig[] {
  const declaring: ParsedConfig[] = [];

  for (const config of configs) {
    if (config[section].entries.some((entry) => matches(entry.key, entry.value))) {
      declaring.push(config);
    }

    if (config[section].clears) {
      break;
    }
  }

  return declaring;
}

function sameSourceName(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

function parseConfig(config: NugetConfigFile): ParsedConfig {
  const xml = config.xml.charCodeAt(0) === 0xfeff ? config.xml.slice(1) : config.xml;

  if (XMLValidator.validate(xml) !== true) {
    throw new Error(`${config.path} is not well-formed XML.`);
  }

  const document = orderedParser.parse(xml) as unknown;
  const configuration = childNodes(document, 'configuration');

  return {
    disabledPackageSources: readSection(childNodes(configuration, 'disabledPackageSources')),
    packageSources: readSection(childNodes(configuration, 'packageSources')),
    path: config.path,
  };
}

function readSection(nodes: readonly OrderedNode[]): ConfigSection {
  let clears = false;
  let entries: ConfigEntry[] = [];

  for (const node of nodes) {
    if ('clear' in node) {
      clears = true;
      entries = [];
      continue;
    }

    if ('add' in node) {
      const attributes = node[':@'];
      const key = isRecord(attributes) ? attributes.key : undefined;
      const value = isRecord(attributes) ? attributes.value : undefined;

      if (typeof key === 'string' && key.trim().length > 0) {
        entries.push({ key: key.trim(), value: typeof value === 'string' ? value : '' });
      }
    }
  }

  return { clears, entries };
}

/** Returns the ordered children of the first element with the given name. */
function childNodes(nodes: unknown, name: string): OrderedNode[] {
  if (!Array.isArray(nodes)) {
    return [];
  }

  const node = nodes.find(
    (candidate): candidate is OrderedNode => isRecord(candidate) && name in candidate,
  );
  const children = node?.[name];
  return Array.isArray(children) ? children.filter(isRecord) : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
