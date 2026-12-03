import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import { localFolders as foldersOnDisk } from '../../../../src/family/extension/workspaceFolder';
import type { WorkspaceFolderLike } from '../../../../src/family/extension/workspaceFolder';
import type {
  Checksum,
  DependencyReference,
  LockStatus,
  ProjectSummary,
  Replacement,
} from '../shared/model';
import type { GoMod, GoRequirement } from './goMod';
import { MAX_GO_MOD_CHARACTERS, parseGoMod } from './goMod';
import type { GoSum } from './goSum';
import { MAX_GO_SUM_CHARACTERS, parseGoSum } from './goSum';
import { parseGoWork } from './goWork';
import type { GoWork } from './goWork';
import { canCreateLock, projectBlockReason } from './changeGuards';
import { compareVersions, isPseudoVersion } from './versions';

/**
 * The file access discovery needs. Locations are opaque strings (URIs in VS Code), so the logic
 * here is testable without a workspace. Reading never needs Go or a network.
 */
export interface WorkspaceFiles {
  displayPath(location: string): string;
  /** Every `go.mod` and `go.work` outside `vendor`, `node_modules`, `.git` and `testdata`. */
  findFiles(): Promise<{ readonly goMods: readonly string[]; readonly goWorks: readonly string[] }>;
  /** The workspace folders: the only places a `go.work` may send a read to. */
  folders(): readonly string[];
  /** Appends path segments, resolving `..`, so `join(file, '..')` is the file's folder. */
  join(location: string, ...segments: string[]): string;
  name(location: string): string;
  /** The text, read to no more than one character past `maxCharacters`; undefined when absent. */
  readText(location: string, maxCharacters: number): Promise<string | undefined>;
}

/**
 * The workspace folders on this disk, as the URI strings locations are compared with. A folder of
 * another scheme, which a committed `.code-workspace` can list, is not a place a `go.work` may send
 * a read to; the family's rule decides which are local.
 */
export function localFolders(
  folders: readonly (WorkspaceFolderLike & { readonly uri: { toString(): string } })[] | undefined,
): string[] {
  return foldersOnDisk(folders).map((folder) => folder.uri.toString());
}

export interface Discovery {
  /**
   * What each project's `go.mod` says, by its location, indirect requirements included: the summary
   * lists direct ones only, and a change is judged against the whole file. Host only; none of it is
   * sent to the webview.
   */
  readonly mods: ReadonlyMap<string, GoMod>;
  readonly projects: readonly ProjectSummary[];
  readonly warnings: readonly string[];
}

interface Candidate {
  readonly directory: string;
  readonly location: string;
  readonly mod: GoMod;
}

interface Member {
  readonly directory: string;
  readonly location: string;
  readonly name: string;
}

/** More modules than any real repository has; a repository chooses how many it holds. */
export const MAX_PROJECTS = 1000;

/** A `use` that is a drive or a root names a place the workspace folder does not contain. */
const ABSOLUTE = /^(?:[A-Za-z]:|[\\/])/u;

export async function discoverProjects(files: WorkspaceFiles): Promise<Discovery> {
  const found = await files.findFiles();
  const byPath = (left: string, right: string): number =>
    files.join(left).localeCompare(files.join(right));
  const warnings: string[] = [];
  const candidates: Candidate[] = [];

  const goMods = [...found.goMods].sort(byPath);

  if (goMods.length > MAX_PROJECTS) {
    warnings.push(
      `The workspace has more than ${String(MAX_PROJECTS)} go.mod files; only the first ${String(MAX_PROJECTS)} are read.`,
    );
  }

  for (const location of goMods.slice(0, MAX_PROJECTS)) {
    const text = await files.readText(location, MAX_GO_MOD_CHARACTERS);

    if (text === undefined) {
      continue;
    }

    try {
      candidates.push({ directory: files.join(location, '..'), location, mod: parseGoMod(text) });
    } catch (error) {
      warnings.push(
        `${files.displayPath(location)} is not a valid go.mod: ${toErrorMessage(error)}`,
      );
    }
  }

  const membership = await workspaces(files, [...found.goWorks].sort(byPath), candidates, warnings);
  const requiredBy = highestRequirements(candidates, membership);
  const projects: ProjectSummary[] = [];

  for (const candidate of candidates) {
    const member = membership.get(candidate.location);
    const lock = await readLock(files, candidate, member);

    projects.push(await summarize(files, candidate, member, lock, requiredBy));
  }

  return {
    mods: new Map(candidates.map((candidate) => [candidate.location, candidate.mod])),
    projects,
    warnings,
  };
}

/** Which modules each `go.work` includes, reading no folder that is outside the workspace. */
async function workspaces(
  files: WorkspaceFiles,
  locations: readonly string[],
  candidates: readonly Candidate[],
  warnings: string[],
): Promise<Map<string, Member>> {
  const known = new Set(candidates.map((candidate) => candidate.location));
  const membership = new Map<string, Member>();

  for (const location of locations) {
    const text = await files.readText(location, MAX_GO_MOD_CHARACTERS);
    let work: GoWork;

    if (text === undefined) {
      continue;
    }

    try {
      work = parseGoWork(text);
    } catch (error) {
      warnings.push(
        `${files.displayPath(location)} is not a valid go.work: ${toErrorMessage(error)}`,
      );
      continue;
    }

    const directory = files.join(location, '..');
    const member: Member = { directory, location, name: `${files.name(directory)} (go.work)` };

    for (const folder of work.uses) {
      const target = resolveUse(files, directory, folder);

      if (target === undefined) {
        warnings.push(
          `${files.displayPath(location)} names a folder outside this workspace; it is not read.`,
        );
      } else if (!known.has(target)) {
        warnings.push(`${files.displayPath(location)} uses a folder that has no go.mod.`);
      } else if (!membership.has(target)) {
        membership.set(target, member);
      }
    }
  }

  return membership;
}

/**
 * The `go.mod` a `use` names, or undefined when it is absolute or leaves the workspace. The text is
 * the repository's: it is resolved against the `go.work`'s folder and the result is tested, never
 * trusted, and an absolute one is not joined at all (a join would turn `/etc` into a subfolder).
 */
function resolveUse(files: WorkspaceFiles, directory: string, folder: string): string | undefined {
  if (ABSOLUTE.test(folder)) {
    return undefined;
  }

  const target = files.join(directory, ...folder.replaceAll('\\', '/').split('/'), 'go.mod');

  return files.folders().some((root) => target.startsWith(root.endsWith('/') ? root : `${root}/`))
    ? target
    : undefined;
}

/** For each module path, the highest version any member of a workspace requires, and who. */
function highestRequirements(
  candidates: readonly Candidate[],
  membership: ReadonlyMap<string, Member>,
): Map<string, Map<string, { readonly by: string; readonly version: string }>> {
  const result = new Map<string, Map<string, { by: string; version: string }>>();

  for (const candidate of candidates) {
    const member = membership.get(candidate.location);

    if (!member) {
      continue;
    }

    const highest =
      result.get(member.location) ?? new Map<string, { by: string; version: string }>();

    result.set(member.location, highest);

    for (const item of direct(candidate.mod)) {
      const current = highest.get(item.path);

      if (!current || compareVersions(item.version, current.version) > 0) {
        highest.set(item.path, { by: candidate.mod.modulePath, version: item.version });
      }
    }
  }

  return result;
}

/** The direct requirements, one for each module path: the highest when a file lists it twice. */
function direct(mod: GoMod): GoRequirement[] {
  const chosen = new Map<string, GoRequirement>();

  for (const item of mod.requires) {
    const current = chosen.get(item.path);

    if (!item.indirect && (!current || compareVersions(item.version, current.version) > 0)) {
      chosen.set(item.path, item);
    }
  }

  return [...chosen.values()];
}

async function readLock(
  files: WorkspaceFiles,
  candidate: Candidate,
  member: Member | undefined,
): Promise<{ readonly sum?: GoSum; readonly status: LockStatus }> {
  for (const location of [
    files.join(candidate.directory, 'go.sum'),
    ...(member ? [files.join(member.directory, 'go.work.sum')] : []),
  ]) {
    const text = await files.readText(location, MAX_GO_SUM_CHARACTERS);
    const relativePath = files.displayPath(location);

    if (text === undefined) {
      continue;
    }

    try {
      return { status: { kind: 'read', relativePath }, sum: parseGoSum(text) };
    } catch (error) {
      return { status: { kind: 'unread', reason: toErrorMessage(error), relativePath } };
    }
  }

  return { status: { kind: 'none' } };
}

async function summarize(
  files: WorkspaceFiles,
  candidate: Candidate,
  member: Member | undefined,
  lock: { readonly sum?: GoSum; readonly status: LockStatus },
  requiredBy: ReadonlyMap<
    string,
    ReadonlyMap<string, { readonly by: string; readonly version: string }>
  >,
): Promise<ProjectSummary> {
  const { mod } = candidate;
  const vendored =
    (await files.readText(files.join(candidate.directory, 'vendor', 'modules.txt'), 1)) !==
    undefined;
  const required = member ? requiredBy.get(member.location) : undefined;
  const indirectCount = new Set(
    mod.requires.filter((item) => item.indirect).map((item) => item.path),
  ).size;
  const listedTwice = (path: string): boolean =>
    mod.requires.filter((item) => !item.indirect && item.path === path).length > 1;

  const packages = direct(mod).map((item): DependencyReference => {
    const replaced = replacement(mod, item);
    const notes = [
      listedTwice(item.path)
        ? 'go.mod requires this module more than once; the highest is used.'
        : undefined,
      isPseudoVersion(item.version)
        ? 'The version is a pseudo-version: a commit, not a release.'
        : undefined,
      replaced === undefined
        ? undefined
        : `Replaced by ${replaced === 'folder' ? 'a folder' : 'another module'} in go.mod, so what is built is not this version.`,
      higherInWorkspace(required?.get(item.path), item.version),
    ].filter((note): note is string => note !== undefined);

    const excluded = mod.excludes
      .filter((entry) => entry.path === item.path)
      .map((entry) => entry.version);

    return {
      baseline: item.version,
      checksum: checksum(lock.sum, item),
      line: item.line,
      path: item.path,
      pseudo: isPseudoVersion(item.version),
      ...(excluded.length > 0 ? { excluded } : {}),
      ...(replaced === undefined ? {} : { replaced }),
      ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
    };
  });

  const guarded = { indirectCount, lock: lock.status, packages, vendored };
  const blocked = projectBlockReason(guarded);

  return {
    canCreateLock: canCreateLock(guarded),
    indirectCount,
    lock: lock.status,
    name: mod.modulePath,
    notes: projectNotes(mod, vendored, indirectCount, lock.status),
    packages,
    relativePath: files.displayPath(candidate.location),
    uri: candidate.location,
    vendored,
    ...(blocked === undefined ? {} : { changeBlockedReason: blocked }),
    ...(mod.goVersion === undefined ? {} : { goVersion: mod.goVersion }),
    ...(member ? { workspace: { name: member.name, uri: member.location } } : {}),
  };
}

function projectNotes(
  mod: GoMod,
  vendored: boolean,
  indirectCount: number,
  lock: LockStatus,
): string[] {
  return [
    indirectCount > 0
      ? `${String(indirectCount)} indirect requirement${indirectCount === 1 ? '' : 's'} ${indirectCount === 1 ? 'is' : 'are'} not listed.`
      : undefined,
    vendored ? 'It has a vendor/modules.txt, so Go builds from the vendor folder.' : undefined,
    mod.unknownDirectives.length > 0
      ? `go.mod has directives this view does not read: ${mod.unknownDirectives.join(', ')}.`
      : undefined,
    lock.kind === 'unread' ? `${lock.relativePath} could not be read: ${lock.reason}.` : undefined,
  ].filter((note): note is string => note !== undefined);
}

/** A replacement of this module at all versions, or at the version `go.mod` requires. */
function replacement(mod: GoMod, item: GoRequirement): Replacement | undefined {
  const found = mod.replaces.find(
    (candidate) =>
      candidate.path === item.path &&
      (candidate.version === undefined || candidate.version === item.version),
  );

  return found?.to.kind;
}

function checksum(sum: GoSum | undefined, item: GoRequirement): Checksum {
  if (!sum) {
    return 'unknown';
  }

  return sum.hashes(item.path, item.version).source ? 'recorded' : 'missing';
}

function higherInWorkspace(
  highest: { readonly by: string; readonly version: string } | undefined,
  version: string,
): string | undefined {
  return highest && compareVersions(highest.version, version) > 0
    ? `The workspace builds ${highest.version}, which ${highest.by} requires.`
    : undefined;
}
