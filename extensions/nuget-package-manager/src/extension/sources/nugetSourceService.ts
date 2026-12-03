import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import * as vscode from 'vscode';

import { toErrorMessage } from '../../../../../src/family/extension/sourcePlace';
import {
  localFolderPaths,
  localFolders,
} from '../../../../../src/family/extension/workspaceFolder';
import type { NugetSource } from '../../shared/model';
import type { NugetConfigFile } from './nugetSourceParser';
import {
  parseDetailedNugetSources,
  parseNugetConfigPaths,
  parseNugetConfigSourceNames,
  resolveSourceProvenance,
} from './nugetSourceParser';
import { addSourceArguments, removeSourceArguments, sourceStateArguments } from './dotnetArguments';
import { resolveDotnet } from './dotnetExecutable';
import { runDotnet } from './dotnetRunner';
import { mergeWorkspaceSources } from './sourceCollection';
import { changeWorkspaceConfig, createWorkspaceConfig } from './workspaceConfigFile';

export interface NugetSourceResult {
  readonly sources: readonly NugetSource[];
  readonly warnings: readonly string[];
}

interface ConfigChain {
  /** Configuration files in effect for the folder, nearest first. */
  readonly paths: readonly string[];
  /** The configuration file at the workspace folder root, which is the only one the CLI writes. */
  readonly workspaceConfig?: string;
}

/** The file names NuGet recognizes, in the order it checks them on case-sensitive systems. */
const NUGET_CONFIG_FILE_NAMES = ['nuget.config', 'NuGet.config', 'NuGet.Config'];

export async function discoverNugetSources(
  output: vscode.OutputChannel,
): Promise<NugetSourceResult> {
  // `dotnet` runs in each folder, by its path: a folder of another scheme names a folder of this
  // disk the repository chose, such as `/`.
  const workspaceFolders = localFolders(vscode.workspace.workspaceFolders);

  if (!vscode.workspace.isTrusted) {
    return {
      sources: [],
      warnings: ['Trust this workspace to resolve its effective NuGet package sources.'],
    };
  }

  const dotnet = resolveDotnet({
    configured: configuredDotnetPath(),
    workspaceFolders: workspaceFolderPaths(),
  });

  if ('reason' in dotnet) {
    return { sources: [], warnings: [dotnet.reason] };
  }

  const dotnetPath = dotnet.executable;
  const warnings: string[] = [];
  const folderSources = await Promise.all(
    workspaceFolders.map(async (folder): Promise<NugetSource[]> => {
      try {
        const [listOutput, chain] = await Promise.all([
          runDotnet(dotnetPath, ['nuget', 'list', 'source', '--format', 'Detailed'], {
            workingDirectory: folder.uri.fsPath,
            workspaceFolders: workspaceFolderPaths(),
          }),
          resolveConfigChain(folder, output),
        ]);

        return resolveSourceProvenance(
          parseDetailedNugetSources(listOutput),
          await readConfigs(chain.paths, output),
          chain.workspaceConfig,
          { name: folder.name, uri: folder.uri.toString() },
          samePath,
        );
      } catch (error) {
        output.appendLine(
          `NuGet source discovery failed for ${folder.name}: ${toErrorMessage(error, 'Unknown dotnet error.')}`,
        );
        warnings.push(`Could not resolve NuGet sources for ${folder.name}.`);
        return [];
      }
    }),
  );

  warnings.sort();

  // Sources keep the CLI's order within each folder, which reflects configuration precedence.
  return {
    sources: mergeWorkspaceSources(
      folderSources
        .flat()
        .sort((left, right) => left.workspaceFolder.localeCompare(right.workspaceFolder)),
    ),
    warnings,
  };
}

export async function addNugetSource(
  workspaceFolder: vscode.WorkspaceFolder,
  name: string,
  location: string,
): Promise<void> {
  await changeConfig(workspaceFolder, await findOrCreateWorkspaceConfig(workspaceFolder), (file) =>
    addSourceArguments(location, name, file),
  );
}

export async function setNugetSourceEnabled(
  workspaceFolder: vscode.WorkspaceFolder,
  name: string,
  enabled: boolean,
): Promise<void> {
  await changeConfig(
    workspaceFolder,
    await findWritableSourceConfig(workspaceFolder, name),
    (file) => sourceStateArguments(enabled, name, file),
  );
}

export async function removeNugetSource(
  workspaceFolder: vscode.WorkspaceFolder,
  name: string,
): Promise<void> {
  await changeConfig(
    workspaceFolder,
    await findWritableSourceConfig(workspaceFolder, name),
    (file) => removeSourceArguments(name, file),
  );
}

function changeConfig(
  workspaceFolder: vscode.WorkspaceFolder,
  configFile: string,
  toArguments: (configFile: string) => string[],
): Promise<void> {
  return changeWorkspaceConfig(configFile, toArguments, (arguments_) =>
    runDotnet(getDotnetPath(), arguments_, {
      workingDirectory: workspaceFolder.uri.fsPath,
      workspaceFolders: workspaceFolderPaths(),
    }),
  );
}

/**
 * The `dotnet` to run, as an absolute path. A relative path, or a name that is found only in the
 * project's folder, is refused with a reason that names the setting; see `resolveDotnet`.
 */
export function getDotnetPath(): string {
  const dotnet = resolveDotnet({
    configured: configuredDotnetPath(),
    workspaceFolders: workspaceFolderPaths(),
  });

  if ('reason' in dotnet) {
    throw new Error(dotnet.reason);
  }

  return dotnet.executable;
}

/** The workspace folders on this disk, read at each run, none of which `dotnet` looks in. */
function workspaceFolderPaths(): string[] {
  return localFolderPaths(vscode.workspace.workspaceFolders);
}

function configuredDotnetPath(): string | undefined {
  return vscode.workspace.getConfiguration('topMarksNuGetPackageManager').get<string>('dotnetPath');
}

/**
 * NuGet reports canonical paths, which can differ from the workspace path through symlinks (macOS
 * `/var` is `/private/var`) or Windows short names, so existing paths are compared by real path.
 */
export function samePath(left: string, right: string): boolean {
  const normalize = (value: string): string => {
    let resolved = path.resolve(value);

    try {
      resolved = realpathSync.native(resolved);
    } catch {
      // A path that does not exist yet is compared as written.
    }

    return process.platform === 'win32' || process.platform === 'darwin'
      ? resolved.toLowerCase()
      : resolved;
  };

  return normalize(left) === normalize(right);
}

/**
 * Uses `dotnet nuget config paths` so NuGet itself decides which files apply. Older SDKs lack the
 * command; provenance then falls back to the workspace file alone and other sources report an
 * unknown origin rather than a guessed one.
 */
async function resolveConfigChain(
  folder: vscode.WorkspaceFolder,
  output?: vscode.OutputChannel,
): Promise<ConfigChain> {
  try {
    const paths = parseNugetConfigPaths(
      await runDotnet(getDotnetPath(), ['nuget', 'config', 'paths'], {
        workingDirectory: folder.uri.fsPath,
        workspaceFolders: workspaceFolderPaths(),
      }),
    );
    const workspaceConfig = paths.find((candidate) =>
      samePath(path.dirname(candidate), folder.uri.fsPath),
    );
    return { paths, ...(workspaceConfig ? { workspaceConfig } : {}) };
  } catch (error) {
    output?.appendLine(
      `Could not list NuGet configuration files for ${folder.name}; only the workspace file is used for source provenance: ${toErrorMessage(error, 'Unknown dotnet error.')}`,
    );
    const workspaceConfig = await probeWorkspaceConfig(folder);
    return workspaceConfig ? { paths: [workspaceConfig], workspaceConfig } : { paths: [] };
  }
}

async function readConfigs(
  paths: readonly string[],
  output: vscode.OutputChannel,
): Promise<NugetConfigFile[]> {
  const configs = await Promise.all(
    paths.map(async (configPath): Promise<NugetConfigFile | undefined> => {
      try {
        return { path: configPath, xml: await readFile(configPath, 'utf8') };
      } catch (error) {
        output.appendLine(
          `Could not read ${configPath}: ${toErrorMessage(error, 'Unknown dotnet error.')}`,
        );
        return undefined;
      }
    }),
  );

  return configs.filter((config): config is NugetConfigFile => config !== undefined);
}

async function findOrCreateWorkspaceConfig(
  workspaceFolder: vscode.WorkspaceFolder,
): Promise<string> {
  const { workspaceConfig } = await resolveConfigChain(workspaceFolder);

  if (workspaceConfig) {
    return workspaceConfig;
  }

  return createWorkspaceConfig(workspaceFolder.uri.fsPath, (location, text) =>
    Promise.resolve(
      vscode.workspace.fs.writeFile(vscode.Uri.file(location), new TextEncoder().encode(text)),
    ),
  );
}

async function probeWorkspaceConfig(
  workspaceFolder: vscode.WorkspaceFolder,
): Promise<string | undefined> {
  for (const fileName of NUGET_CONFIG_FILE_NAMES) {
    const candidate = vscode.Uri.joinPath(workspaceFolder.uri, fileName);

    try {
      await vscode.workspace.fs.stat(candidate);
      return candidate.fsPath;
    } catch {
      // NuGet checks the next recognized file name.
    }
  }

  return undefined;
}

async function findWritableSourceConfig(
  workspaceFolder: vscode.WorkspaceFolder,
  name: string,
): Promise<string> {
  const { workspaceConfig } = await resolveConfigChain(workspaceFolder);
  const sourceNames = workspaceConfig
    ? parseNugetConfigSourceNames(await readFile(workspaceConfig, 'utf8'))
    : new Set<string>();

  if (!workspaceConfig || !sourceNames.has(name.toLowerCase())) {
    throw new Error(`NuGet source "${name}" is not declared in the workspace NuGet.Config.`);
  }

  return workspaceConfig;
}
