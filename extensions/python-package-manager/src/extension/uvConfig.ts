import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import { globMatches } from '../../../../src/family/extension/glob';
import { segmentsOf, uvExcludePatternMatches, windowsTrimmedPattern } from './memberPatterns';
import type { FolderEntry, WorkspaceFiles } from './projects';
import type { PyProject } from './pyproject';
import { MAX_PYPROJECT_CHARACTERS, parsePyProject } from './pyproject';

/**
 * The files uv reads for a project that this view did not count. The withholding of credentials and
 * the refusals of placeholders are decided from the files the view reads, so a uv project for which
 * uv may read any other is not run at all. uv's own discovery is not modelled, only bounded from
 * outside:
 *
 * - uv 0.11.32 (its source, read, not run) looks for its settings from the workspace root, or the
 *   project's folder, up through every folder to the root of the disk, and takes the first
 *   `uv.toml`
 *   or `pyproject.toml` with a `[tool.uv]` table; it looks for a workspace root from the project's
 *   folder up to the root of the disk as well. So every folder from the project's own up to the
 *   root of the disk is looked in here, by path, past the workspace folder, and without stopping
 *   where uv would: any `uv.toml` there that the view did not count, or `pyproject.toml` with a
 *   `[tool.uv]` table that is neither the project's nor its workspace root's, refuses it. A
 *   `pyproject.toml` with no `[tool.uv]` gives uv no setting and no workspace, and is passed over.
 * - uv takes as a member every folder a `members` pattern of the root reaches on the disk, whatever
 *   it is called, so the root's patterns are followed on the disk the way uv's `glob` follows them
 *   (`membersOf`), not taken from the search, which the workspace's own settings can narrow, and a
 *   `pyproject.toml` found that is not a member the view read (in a folder discovery skips, in an
 *   environment, past the first 1,000, unreadable, with no `[project]`, hidden from the search or
 *   under another spelling) refuses every member of that workspace.
 * - A file in the way that cannot be read, or a search that found more than it reads, refuses it.
 */
export type UvConfigUnread =
  | { readonly kind: 'too-many' }
  | { readonly kind: 'too-deep' }
  /** `inside`: the file is in one of the folders open in VS Code. */
  | { readonly kind: 'above'; readonly file: string; readonly inside: boolean }
  | { readonly kind: 'unreadable'; readonly file: string; readonly reason: string }
  | {
      readonly kind: 'member';
      readonly member: string;
      readonly root: string;
      readonly why: MissedMember;
    }
  | { readonly kind: 'members-unread'; readonly root: string }
  | { readonly kind: 'trimmed-pattern'; readonly root: string; readonly pattern: string };

/** Why a member uv takes is not one the view read: each has its own advice. */
export type MissedMember =
  | { readonly kind: 'unreadable'; readonly reason: string }
  | { readonly kind: 'no-project' }
  /** Read as a project, but not as a member of this root: matched another way, or nested. */
  | { readonly kind: 'not-a-member' }
  /** Never returned by the search: a skipped folder, an environment, hidden, or past 1,000. */
  | { readonly kind: 'not-found' };

/** The sentence every refusal for an uncounted file holds, by which it is told from the others. */
export const UV_CONFIG_UNREAD =
  'This view cannot tell where uv would send a user name or password of yours, or what it would fetch, so nothing is changed here.';

/** Why uv is not run for a project, from what `UvConfigCheck` found. */
export function uvConfigReason(unread: UvConfigUnread): string {
  switch (unread.kind) {
    case 'too-many':
      return `The workspace has more than 1,000 pyproject.toml or uv.toml files, so this view cannot tell which of them uv may read for this project. ${UV_CONFIG_UNREAD} Open the project’s own folder in VS Code instead.`;
    case 'too-deep':
      return `This project’s folder lies deeper than this view looks above it, so it cannot tell which files uv may read for it. ${UV_CONFIG_UNREAD} Change the project in a terminal.`;
    case 'above':
      return `uv may read ${unread.file} for this project (a uv.toml, or a pyproject.toml with a [tool.uv] table, in its folder or a folder above it), and this view does not count it. ${UV_CONFIG_UNREAD} ${
        unread.inside
          ? 'It is inside the folders open here, so opening another folder does not change this: change the project in a terminal. (A uv workspace whose root has no [project] table is not one this view reads.)'
          : 'It is above the folders open here: if it is your repository’s, open the folder that holds it in VS Code instead; if it is not, move it away.'
      }`;
    case 'unreadable':
      return `${unread.file} could not be read (${unread.reason}), and uv may read it for this project. ${UV_CONFIG_UNREAD} Make it readable, or change the project in a terminal.`;
    case 'member':
      return `Its uv workspace’s ${unread.root} takes ${unread.member} as a member, ${missedText(unread.why)} uv locks every member together. ${UV_CONFIG_UNREAD} ${missedAdvice(unread.why)}`;
    case 'trimmed-pattern':
      return trimmedPatternReason(unread.root, unread.pattern);
    case 'members-unread':
      return `Its uv workspace’s ${unread.root} lists its members in a way this view cannot follow (an entry that is not a path or a pattern of * and **, one that leaves the root, one that holds a \\ where it is a letter of a name, a folder reached twice below ** where it excludes some, or too many). ${UV_CONFIG_UNREAD} Change the project in a terminal.`;
  }
}

/**
 * Why a project under a root with a pattern part that ends in a period or a space is refused, on
 * Windows.
 */
export function trimmedPatternReason(root: string, pattern: string): string {
  return `Its uv workspace’s ${root} names "${pattern}" in its members or exclude, and on Windows a name that ends in a period or a space is taken without it, so uv may take a folder as a member that this view does not, and which tool and lock this project uses cannot be told. ${UV_CONFIG_UNREAD} Remove the period or space from the pattern, or change the project in a terminal.`;
}

function missedText(why: MissedMember): string {
  switch (why.kind) {
    case 'unreadable':
      return `and this view could not read it (${why.reason}).`;
    case 'no-project':
      return 'and it has no [project] table, so this view does not read it as a project.';
    case 'not-a-member':
      return 'and this view read it as a project but not as one of this workspace’s members: it takes the pattern or the exclude another way, or the project is under another.';
    case 'not-found':
      return 'and this view did not find it: it is in a folder this view skips (such as build, node_modules or one with a pyvenv.cfg), hidden from VS Code’s search by the workspace’s own settings, or past the first 1,000 files.';
  }
}

function missedAdvice(why: MissedMember): string {
  switch (why.kind) {
    case 'unreadable':
      return 'Make it readable, or change the project in a terminal.';
    case 'no-project':
      return 'Give it a [project] table, or change the project in a terminal.';
    case 'not-a-member':
      return 'Change the project in a terminal.';
    case 'not-found':
      return 'Move it out of such a folder, or change the project in a terminal.';
  }
}

/** A uv workspace root as discovery read it. */
export interface UvRoot {
  readonly directory: string;
  readonly location: string;
  readonly pyproject: PyProject;
}

export interface UvConfigInputs {
  /** Every project discovery read, by location, and the root it was read as a member of. */
  readonly projects: readonly string[];
  readonly memberOf: (location: string) => string | undefined;
  /** A search found more files than discovery reads. */
  readonly overflow: boolean;
}

type Look =
  | { readonly kind: 'none' }
  | { readonly kind: 'counted-by-uv' }
  | { readonly kind: 'no-uv-table' }
  | { readonly kind: 'unreadable'; readonly reason: string };

/** More folders than any path on a real disk has above it. */
const MAX_DEPTH = 256;

/** One refresh's check; each file is looked at once however many projects lie under it. */
export class UvConfigCheck {
  private readonly looks = new Map<string, Promise<Look>>();
  private readonly reals = new Map<string, Promise<string>>();
  private readonly roots = new Map<string, Promise<UvConfigUnread | undefined>>();
  /**
   * What the member reader may spend in this refresh, for every root together, so that many roots,
   * one inside another, cannot each spend a budget of their own.
   */
  private namesLeft = MAX_NAMES;
  private matchingLeft = MAX_MATCHING_CHARACTERS;
  private members: Promise<ReadonlyMap<string, ReadonlySet<string | undefined>>> | undefined;

  public constructor(
    private readonly files: WorkspaceFiles,
    private readonly inputs: UvConfigInputs,
  ) {}

  /**
   * What refuses a uv project, or undefined. `root` is its workspace root, if it has one, and
   * `countedUvTomls` the `uv.toml` files whose indexes were counted for it.
   */
  public async unreadFor(
    project: { readonly directory: string; readonly location: string },
    root: UvRoot | undefined,
    countedUvTomls: readonly string[],
  ): Promise<UvConfigUnread | undefined> {
    if (this.inputs.overflow) {
      return { kind: 'too-many' };
    }

    const own = [project.location, ...(root ? [root.location] : []), ...countedUvTomls];
    const counted = new Set(await Promise.all(own.map((location) => this.real(location))));
    // uv may look above the folder by the name it was started in or by its real folder: on Windows,
    // through a junction or a link, it looked above the name. The view found each by a name that
    // may go through a link, so the folders above both are walked, the project's and its root's.
    const starts = [project.directory, ...(root ? [root.directory] : [])];
    const folders = [
      ...starts.map((folder) => this.files.join(folder)),
      ...(await Promise.all(starts.map((folder) => this.real(folder)))),
    ];

    for (const start of new Set(folders)) {
      const found = await this.above(start, counted);

      if (found !== undefined) {
        return found;
      }
    }

    return root === undefined ? undefined : this.missedMember(root);
  }

  /** Every file from `start` up to the root of the disk that uv may read and was not counted. */
  private async above(
    start: string,
    counted: ReadonlySet<string>,
  ): Promise<UvConfigUnread | undefined> {
    let folder: string | undefined = start;

    for (let depth = 0; folder !== undefined && depth < MAX_DEPTH; depth += 1) {
      // In uv's order: a `uv.toml` is taken before the `pyproject.toml` beside it.
      for (const name of ['uv.toml', 'pyproject.toml'] as const) {
        const location = this.files.join(folder, name);
        const look = await this.look(location, name);
        const refuses =
          look.kind === 'unreadable' ||
          ((look.kind === 'counted-by-uv' || (name === 'uv.toml' && look.kind !== 'none')) &&
            !counted.has(await this.real(location)));

        if (refuses) {
          return this.unread(location, look);
        }
      }

      const up = this.files.parent(folder);

      // Spelt as discovery spells a folder.
      folder = up === undefined ? undefined : this.files.join(up);
    }

    return folder === undefined ? undefined : { kind: 'too-deep' };
  }

  /** A location by its real path, or by its own name where it has none (nothing is there). */
  private real(location: string): Promise<string> {
    const known =
      this.reals.get(location) ??
      this.files.realPath(location).then((real) => this.files.join(real ?? location));

    this.reals.set(location, known);
    return known;
  }

  private unread(location: string, look: Look): UvConfigUnread {
    const file = this.files.displayPath(location);

    return look.kind === 'unreadable'
      ? { file, kind: 'unreadable', reason: look.reason }
      : { file, inside: this.files.isInWorkspace(location), kind: 'above' };
  }

  private look(location: string, kind: 'pyproject.toml' | 'uv.toml'): Promise<Look> {
    const known = this.looks.get(location) ?? this.read(location, kind);

    this.looks.set(location, known);
    return known;
  }

  private async read(location: string, kind: 'pyproject.toml' | 'uv.toml'): Promise<Look> {
    let text: string | undefined;

    try {
      // A uv.toml is refused for being there, so a byte tells enough.
      text = await this.files.readTextIfPresent(
        location,
        kind === 'uv.toml' ? 0 : MAX_PYPROJECT_CHARACTERS,
      );
    } catch (error) {
      return { kind: 'unreadable', reason: toErrorMessage(error) };
    }

    if (text === undefined) {
      return { kind: 'none' };
    }

    if (kind === 'uv.toml') {
      return { kind: 'counted-by-uv' };
    }

    try {
      return parsePyProject(text).hasUvTable ? { kind: 'counted-by-uv' } : { kind: 'no-uv-table' };
    } catch (error) {
      return { kind: 'unreadable', reason: toErrorMessage(error) };
    }
  }

  private missedMember(root: UvRoot): Promise<UvConfigUnread | undefined> {
    const known = this.roots.get(root.location) ?? this.membersOf(root);

    this.roots.set(root.location, known);
    return known;
  }

  /**
   * The root's members as uv's `glob` finds them, on the disk and not from the search, which a
   * workspace's own `files.exclude` and `search.followSymlinks` can narrow. From the root's real
   * folder, where uv starts, each part of a pattern with no `*` is asked for by name, so a disk
   * that ignores case answers for another spelling as it does for uv; a part with `*` lists the
   * folder and matches each name as `glob` does, letter for letter; `**` takes the folder and every
   * folder under it. Links are followed. Each `pyproject.toml` found is known by its real path and
   * must be one discovery read as a member of this root.
   */
  private async membersOf(root: UvRoot): Promise<UvConfigUnread | undefined> {
    const workspace = root.pyproject.uvWorkspace;

    if (workspace === undefined) {
      return undefined;
    }

    const display = this.files.displayPath(root.location);
    // Not reached today: discovery gives every project under such a root no tool, so the reader is
    // not asked about it. Kept so the reader stays safe alone, as it was asked to be, should
    // discovery's refusal ever change.
    const trimmed = windowsTrimmedPattern([...workspace.members, ...workspace.exclude]);

    if (trimmed !== undefined) {
      return { kind: 'trimmed-pattern', pattern: trimmed, root: display };
    }

    if (
      workspace.membersUnread ||
      workspace.members.some(unfollowable) ||
      (process.platform !== 'win32' &&
        [...workspace.members, ...workspace.exclude].some((entry) => entry.includes('\\')))
    ) {
      return { kind: 'members-unread', root: display };
    }

    const base = await this.real(root.directory);
    const memberOf = await this.membersByRealPath();
    // With an exclude, the names a folder is reached by decide whether it is a member, and below **
    // a real folder met again is not walked under its second name.
    const budget: Budget = { refuseRevisit: workspace.exclude.length > 0 };

    for (const pattern of workspace.members) {
      let folders: readonly Reached[];

      try {
        folders = await this.expand({ location: base, names: [] }, segmentsOf(pattern), budget);
      } catch (error) {
        return error instanceof UnreadFolder
          ? { file: this.files.displayPath(error.folder), kind: 'unreadable', reason: error.reason }
          : { kind: 'members-unread', root: display };
      }

      for (const folder of folders) {
        const relative = folder.names.join('/');

        // Matching an exclude against a folder is charged by its characters.
        try {
          for (const pattern of workspace.exclude) {
            this.chargeMatching(pattern, relative);
          }
        } catch {
          return { kind: 'members-unread', root: display };
        }

        if (
          relative === '' ||
          workspace.exclude.some((pattern) => uvExcludePatternMatches(pattern, relative))
        ) {
          continue;
        }

        const pyproject = this.files.join(folder.location, 'pyproject.toml');
        let there: boolean;

        try {
          there = (await this.files.readTextIfPresent(pyproject, 0)) !== undefined;
        } catch {
          there = true;
        }

        const roots = there ? memberOf.get(await this.real(pyproject)) : undefined;

        if (there && roots?.has(root.location) !== true) {
          return {
            kind: 'member',
            member: this.files.displayPath(pyproject),
            root: display,
            why: roots === undefined ? await this.whyMissed(pyproject) : { kind: 'not-a-member' },
          };
        }
      }
    }

    return undefined;
  }

  /** Why a member's `pyproject.toml` that discovery did not read as a project was not. */
  private async whyMissed(location: string): Promise<MissedMember> {
    try {
      const text = await this.files.readTextIfPresent(location, MAX_PYPROJECT_CHARACTERS);
      const pyproject = text === undefined ? undefined : parsePyProject(text);

      return pyproject !== undefined && !pyproject.hasProjectTable && !pyproject.hasPoetryTable
        ? { kind: 'no-project' }
        : { kind: 'not-found' };
    } catch (error) {
      return { kind: 'unreadable', reason: toErrorMessage(error) };
    }
  }

  /** The folders a pattern's parts reach from `from`; throws past the budget or an unread folder. */
  private async expand(
    from: Reached,
    parts: readonly string[],
    budget: Budget,
  ): Promise<Reached[]> {
    let reached: Reached[] = [from];

    for (const part of parts) {
      const next = new Map<string, Reached>();

      for (const folder of reached) {
        for (const found of await this.step(folder, part, budget)) {
          next.set(found.location, found);
        }
      }

      reached = [...next.values()];
    }

    return reached;
  }

  /**
   * Matching a pattern against a name costs at most the product of their lengths, each plus one
   * (the sum of `globMatches`' tables over the matcher's cells), whatever their parts.
   */
  private chargeMatching(pattern: string, name: string): void {
    this.matchingLeft -= (pattern.length + 1) * (name.length + 1);

    if (this.matchingLeft < 0) {
      throw new TooManyFolders();
    }
  }

  private async step(folder: Reached, part: string, budget: Budget): Promise<Reached[]> {
    // Each name listed or asked for, and the path built to it, so a deep ** costs its depth.
    const spend = (count: number): void => {
      this.namesLeft -= count + folder.names.length;

      if (this.namesLeft < 0) {
        throw new TooManyFolders();
      }
    };

    if (part === '**') {
      return this.below(folder, spend, new Set(), budget.refuseRevisit);
    }

    if (!part.includes('*')) {
      spend(1);
      const location = this.files.join(folder.location, part);

      return (await this.files.isFolder(location))
        ? [{ location, names: [...folder.names, part] }]
        : [];
    }

    const entries = await this.list(folder.location);

    spend(entries.length);

    for (const entry of entries) {
      this.chargeMatching(part, entry.name);
    }

    return entries
      .filter((entry) => entry.folder && globMatches(part, entry.name))
      .map((entry) => ({
        location: this.files.join(folder.location, entry.name),
        names: [...folder.names, entry.name],
      }));
  }

  /** The folder and every folder under it, each real folder once, so a loop of links ends. */
  // No bound of depth, as `glob` has none: each folder down costs at least the one name that leads
  // to it, so the budget of names bounds the depth too.
  private async below(
    folder: Reached,
    spend: (count: number) => void,
    seen: Set<string>,
    refuseRevisit: boolean,
  ): Promise<Reached[]> {
    const real = await this.real(folder.location);

    if (seen.has(real)) {
      if (refuseRevisit) {
        throw new RevisitedFolder();
      }

      return [];
    }

    seen.add(real);

    const entries = await this.list(folder.location);
    const found: Reached[] = [folder];

    spend(entries.length + folder.names.length);

    for (const entry of entries.filter((each) => each.folder)) {
      found.push(
        ...(await this.below(
          {
            location: this.files.join(folder.location, entry.name),
            names: [...folder.names, entry.name],
          },
          spend,
          seen,
          refuseRevisit,
        )),
      );
    }

    return found;
  }

  private async list(folder: string): Promise<readonly FolderEntry[]> {
    try {
      return await this.files.listFolder(folder);
    } catch (error) {
      throw new UnreadFolder(folder, toErrorMessage(error));
    }
  }

  /**
   * Each project discovery read, by the real path of its `pyproject.toml`, to the roots it was read
   * as a member of: one folder found under two names, one through a link, is read twice.
   */
  private membersByRealPath(): Promise<ReadonlyMap<string, ReadonlySet<string | undefined>>> {
    this.members ??= Promise.all(
      this.inputs.projects.map(
        async (location) => [await this.real(location), this.inputs.memberOf(location)] as const,
      ),
    ).then((pairs) => {
      const byReal = new Map<string, Set<string | undefined>>();

      for (const [real, root] of pairs) {
        byReal.set(real, new Set([...(byReal.get(real) ?? []), root]));
      }

      return byReal;
    });

    return this.members;
  }
}

/** A folder a pattern reached, and the names that reached it from the root. */
interface Reached {
  readonly location: string;
  readonly names: readonly string[];
}

/**
 * Names the member reader may list or ask for in one refresh, each with the length of the path built
 * to it, for every root together: past it, the root being read is refused. A workspace of 50 roots
 * of 200 members two folders deep spends some 30,000.
 */
const MAX_NAMES = 100_000;

/**
 * Characters of matching the reader may spend in one refresh, a pattern's length times a name's:
 * a workspace of 5,000 folders 40 characters deep with 20 excludes of 20 characters spends some
 * 86 million; an ordinary one, well under a million.
 */
const MAX_MATCHING_CHARACTERS = 100_000_000;

/** Whether a folder met twice below `**` refuses the root being read. */
interface Budget {
  readonly refuseRevisit: boolean;
}

class TooManyFolders extends Error {}

class RevisitedFolder extends Error {}

class UnreadFolder extends Error {
  public constructor(
    public readonly folder: string,
    public readonly reason: string,
  ) {
    super(reason);
  }
}

/**
 * A pattern the member reader does not follow as uv's `glob` does: `?` and `[…]`, which it takes as
 * themselves, and a pattern that is absolute or leaves the root, which it never walks.
 */
function unfollowable(pattern: string): boolean {
  return (
    /[?[\]]/u.test(pattern) ||
    /^(?:[\\/~]|[A-Za-z]:)/u.test(pattern) ||
    segmentsOf(pattern).includes('..')
  );
}
