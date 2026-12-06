import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import type { DependencyReference, PackageManagerName, ProjectSummary } from '../shared/model';
import { isValidPackageName } from '../shared/names';
import type { LockfileReader } from './lockfiles';
import { READABLE_LOCKFILES, readLockfile } from './lockfiles';
import { chooseManager, LOCKFILE_NAMES, parseManifest } from './manifest';
import { plausibleVersion } from './versions';

/**
 * The file access discovery needs. Locations are opaque strings (URIs in VS Code), so the logic
 * here is testable without a workspace.
 */
export interface WorkspaceFiles {
  /** The directory of a location, then its parents, ending at the workspace folder that holds it. */
  directoriesToRoot(location: string): string[];
  displayPath(location: string): string;
  exists(location: string): Promise<boolean>;
  findManifests(): Promise<readonly string[]>;
  /** Whether an editor holds changes to the file that are not saved to disk. */
  hasUnsavedChanges(location: string): boolean;
  join(directory: string, name: string): string;
  name(location: string): string;
  /**
   * A file's text for an edit: only UTF-8 that writes back as the same bytes, its byte-order mark
   * kept, and no larger than `maxCharacters`; undefined only when there is no such file. Any other
   * failure throws, so an edit never mistakes a file it could not read for an empty one.
   */
  readEditableText(location: string, maxCharacters: number): Promise<string | undefined>;
  readText(location: string): Promise<string | undefined>;
  workspaceFolders(): readonly string[];
  /**
   * Why the extension may not write the file, or undefined: it is a symbolic link, its folder is
   * outside every workspace folder once links are followed, or an editor holds unsaved changes.
   */
  writeRefusal(location: string): Promise<string | undefined>;
  /**
   * Replaces a file's content, creating it when it does not exist, through a temporary file and a
   * rename, so a file swapped for a link after `writeRefusal` is replaced and not written through.
   */
  writeText(location: string, text: string): Promise<void>;
}

/** More package.json files than any real repository has; the search asks for one more, to notice. */
export const MAX_PROJECTS = 1000;

export interface Discovery {
  readonly projects: readonly ProjectSummary[];
  readonly warnings: readonly string[];
}

export async function discoverProjects(
  files: WorkspaceFiles,
  fallbackManager: string,
): Promise<Discovery> {
  const manifests = [...(await files.findManifests())].sort((left, right) =>
    files.displayPath(left).localeCompare(files.displayPath(right)),
  );
  const lockfiles = new Map<string, Promise<LockfileReader | undefined>>();
  const warnings: string[] = [];
  const projects: ProjectSummary[] = [];

  if (manifests.length > MAX_PROJECTS) {
    warnings.push(
      `The workspace has more than ${String(MAX_PROJECTS)} package.json files; only the first ${String(MAX_PROJECTS)} are read.`,
    );
  }

  for (const manifestLocation of manifests.slice(0, MAX_PROJECTS)) {
    const text = await files.readText(manifestLocation);

    if (text === undefined) {
      continue;
    }

    let parsed;

    try {
      parsed = parseManifest(text);
    } catch (error) {
      warnings.push(
        `${files.displayPath(manifestLocation)} is not a valid package.json: ${toErrorMessage(error)}`,
      );
      continue;
    }

    const directories = files.directoriesToRoot(manifestLocation);
    const lockfilesByDirectory = await Promise.all(
      directories.map(async (directory) => {
        const present = await Promise.all(
          LOCKFILE_NAMES.map(async (name) =>
            (await files.exists(files.join(directory, name))) ? name : undefined,
          ),
        );
        return present.filter((name): name is string => name !== undefined);
      }),
    );
    const choice = chooseManager(parsed.packageManager, lockfilesByDirectory, fallbackManager);
    const readable = READABLE_LOCKFILES[choice.manager];
    const lockDepth = lockfilesByDirectory.findIndex((names) =>
      names.some((name) => readable.includes(name)),
    );
    const binaryBunLock =
      choice.manager === 'bun' &&
      lockDepth < 0 &&
      lockfilesByDirectory.some((names) => names.includes('bun.lockb'));
    const lockName = readable.find((name) => lockfilesByDirectory[lockDepth]?.includes(name));
    const lock =
      lockDepth >= 0 && lockName
        ? await readLock(
            files,
            lockfiles,
            choice.manager,
            files.join(directories[lockDepth] as string, lockName),
          )
        : undefined;
    const bunLockbWarning =
      'Bun wrote a binary lockfile (bun.lockb), which is not read. Versions come from node_modules when it is installed; with Bun 1.2 or later, bun install writes bun.lock, which is.';

    if (binaryBunLock && !warnings.includes(bunLockbWarning)) {
      warnings.push(bunLockbWarning);
    }

    const projectPath = directories
      .slice(0, Math.max(lockDepth, 0))
      .reverse()
      .map((directory) => files.name(directory))
      .join('/');
    const relativePath = files.displayPath(manifestLocation);
    const lockDirectory = directories[lockfilesByDirectory.findIndex((names) => names.length > 0)];

    projects.push({
      manager: choice.manager,
      managerSource: choice.source,
      name: parsed.name ?? files.name(directories[0] as string),
      packages: await Promise.all(
        parsed.dependencies.map((dependency) =>
          resolveDependency(files, directories, lock, projectPath, dependency),
        ),
      ),
      relativePath,
      ...(lockDirectory === undefined ? {} : { lockDirectory }),
      uri: manifestLocation,
      ...(parsed.vscodeEngine === undefined ? {} : { vscodeEngine: parsed.vscodeEngine }),
      ...(choice.blockedReason ? { writeBlockedReason: choice.blockedReason } : {}),
    });
  }

  return { projects, warnings };
}

/**
 * Where the version that is installed comes from, best first: the project's lockfile, then the copy
 * in `node_modules`, which a project that does not commit its lockfile still has once it has been
 * installed. A version is taken only when the dependency's range allows it, since a lockfile or a
 * folder left over from before a manifest was edited would otherwise name the wrong one.
 */
async function resolveDependency(
  files: WorkspaceFiles,
  directories: readonly string[],
  lock: LockfileReader | undefined,
  projectPath: string,
  dependency: Omit<DependencyReference, 'resolved' | 'resolvedFrom'>,
): Promise<DependencyReference> {
  const fromLock = plausibleVersion(
    dependency.range,
    lock?.resolve(projectPath, dependency.name, dependency.range),
  );

  if (fromLock) {
    return { ...dependency, resolved: fromLock, resolvedFrom: 'lockfile' };
  }

  const installed = plausibleVersion(
    dependency.range,
    await installedVersion(files, directories, dependency.name),
  );

  return installed ? { ...dependency, resolved: installed, resolvedFrom: 'installed' } : dependency;
}

/** The version in the nearest `node_modules/<name>/package.json`, walking up as Node does. */
async function installedVersion(
  files: WorkspaceFiles,
  directories: readonly string[],
  name: string,
): Promise<string | undefined> {
  // The name is joined into a location, so it must be a package name and not a path.
  if (!isValidPackageName(name)) {
    return undefined;
  }

  for (const directory of directories) {
    const text = await files.readText(
      files.join(files.join(files.join(directory, 'node_modules'), name), 'package.json'),
    );

    if (text !== undefined) {
      try {
        const version = (JSON.parse(text) as { version?: unknown } | null)?.version;
        return typeof version === 'string' ? version : undefined;
      } catch {
        return undefined;
      }
    }
  }

  return undefined;
}

function readLock(
  files: WorkspaceFiles,
  cache: Map<string, Promise<LockfileReader | undefined>>,
  manager: PackageManagerName,
  location: string,
): Promise<LockfileReader | undefined> {
  let entry = cache.get(location);

  if (!entry) {
    // An unreadable lockfile only costs the versions it gave; the next source of a version is used.
    entry = files
      .readText(location)
      .then((text) => (text === undefined ? undefined : readLockfile(manager, text)));
    cache.set(location, entry);
  }

  return entry;
}
