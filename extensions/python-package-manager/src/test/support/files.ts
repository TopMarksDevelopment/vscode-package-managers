import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import {
  readTextIfPresent,
  readTextUpTo,
  UnreadableFileError,
} from '../../../../../src/family/extension/fileText';

import { isInside } from '../../../../../src/family/extension/workspaceFolder';
import type { FolderEntry, WorkspaceFiles } from '../../extension/projects';

/** A path with `/` between folders, as the extension's locations are. */
function slashed(location: string): string {
  return path.sep === '/' ? location : location.split(path.sep).join('/');
}

const EXCLUDED = [
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '.tox',
  '.nox',
  '__pypackages__',
  'site-packages',
  'dist',
  'build',
  '.eggs',
];

/** The names discovery reads as requirements files, as the real search's patterns do. */
function isRequirementsFile(location: string): boolean {
  const name = path.posix.basename(location);
  const folder = path.posix.basename(path.posix.dirname(location));

  return (
    name.endsWith('.txt') &&
    (name === 'requirements.txt' ||
      name.startsWith('requirements-') ||
      name.startsWith('requirements_') ||
      name.endsWith('-requirements.txt') ||
      name.endsWith('_requirements.txt') ||
      folder === 'requirements')
  );
}

/** The text of a file that is there and cannot be read: `readTextIfPresent` throws for it. */
export const UNREADABLE = '\u0000 unreadable \u0000';

type Found = Awaited<ReturnType<WorkspaceFiles['findFiles']>>;

function sort(locations: readonly string[]): Found {
  const searched = locations.filter(
    (location) => !location.split('/').some((segment) => EXCLUDED.includes(segment)),
  );
  const named = (name: string): string[] =>
    searched.filter((location) => path.posix.basename(location) === name);

  return {
    // An environment is found wherever it is, which is how one in a folder of any name is skipped.
    environments: locations.filter((location) => path.posix.basename(location) === 'pyvenv.cfg'),
    pyprojects: named('pyproject.toml'),
    requirements: searched.filter(isRequirementsFile),
    uvTomls: named('uv.toml'),
  };
}

/**
 * In-memory workspace. Locations are POSIX paths under `/ws`, which is the one workspace folder,
 * and `findFiles` skips what the real search skips. Every read is recorded, so a test can say what
 * was never opened.
 */
export class MemoryFiles implements WorkspaceFiles {
  public readonly reads: string[] = [];

  /**
   * `unsearched` are folders the search does not return, as a workspace's own `files.exclude` can
   * hide them from VS Code's; what is in them is still on the disk. `ignoreCase` is a disk that
   * answers for any spelling of a name, as macOS's and Windows's do by default; a real path is then
   * the name as stored.
   */
  public constructor(
    private readonly contents: ReadonlyMap<string, string>,
    private readonly options: MemoryOptions = {},
  ) {}

  /**
   * Every file and folder by its spelling on this disk's rules about case (lower case where it
   * ignores case), to the spelling stored; and each folder's entries. Built once, as the contents
   * do not change, so a test of many thousand files runs in time proportional to what it asks.
   */
  private index:
    | {
        readonly children: Map<string, Map<string, boolean>>;
        readonly spelled: Map<string, string>;
      }
    | undefined;

  private key(location: string): string {
    return this.options.ignoreCase === true ? location.toLowerCase() : location;
  }

  private built(): NonNullable<MemoryFiles['index']> {
    if (this.index === undefined) {
      const children = new Map<string, Map<string, boolean>>();
      const spelled = new Map<string, string>();

      for (const file of this.contents.keys()) {
        spelled.set(this.key(file), file);

        let at = file.lastIndexOf('/');
        let child = file;

        while (at > 0) {
          const folder = file.slice(0, at);
          const entries = children.get(folder) ?? new Map<string, boolean>();
          const name = child.slice(at + 1);

          entries.set(name, entries.get(name) === true || child !== file);
          children.set(folder, entries);

          if (spelled.has(this.key(folder))) {
            break;
          }

          spelled.set(this.key(folder), folder);
          child = folder;
          at = folder.lastIndexOf('/');
        }
      }

      this.index = { children, spelled };
    }

    return this.index;
  }

  /** The stored spelling of a location, file or folder, on this disk's rules about case. */
  private stored(location: string): string | undefined {
    return this.built().spelled.get(this.key(location));
  }

  public displayPath(location: string): string {
    return location.replace(/^\/ws\//u, '');
  }

  public findFiles(): Promise<Found> {
    const unsearched = this.options.unsearched ?? [];

    return Promise.resolve(
      sort(
        [...this.contents.keys()].filter(
          (location) =>
            location.startsWith('/ws/') &&
            !unsearched.some((folder) => location.startsWith(`/ws/${folder}/`)),
        ),
      ),
    );
  }

  public isInWorkspace(location: string): boolean {
    return location.startsWith('/ws/');
  }

  /** The location with every link on the way followed, a bounded number of times. */
  private resolve(location: string): string {
    const links = Object.entries(this.options.links ?? {});
    let current = location;

    for (let hops = 0; hops < 64; hops += 1) {
      const link = links.find(([from]) => current === from || current.startsWith(`${from}/`));

      if (link === undefined) {
        return current;
      }

      current = `${link[1]}${current.slice(link[0].length)}`;
    }

    return current;
  }

  public isFolder(location: string): Promise<boolean> {
    const stored = this.stored(this.resolve(location));

    return Promise.resolve(stored !== undefined && this.built().children.has(stored));
  }

  public listFolder(location: string): Promise<readonly FolderEntry[]> {
    const folder = this.resolve(location);

    if ((this.options.unlistable ?? []).includes(folder)) {
      return Promise.reject(new Error('EACCES'));
    }

    const entries = new Map(this.built().children.get(this.stored(folder) ?? folder) ?? []);

    for (const link of Object.keys(this.options.links ?? {})) {
      if (path.posix.dirname(link) === folder) {
        entries.set(path.posix.basename(link), true);
      }
    }

    return Promise.resolve([...entries].map(([name, isFolder]) => ({ folder: isFolder, name })));
  }

  public join(location: string, ...segments: string[]): string {
    return path.posix.join(location, ...segments);
  }

  public name(location: string): string {
    return path.posix.basename(location);
  }

  public parent(folder: string): string | undefined {
    return folder === '/' ? undefined : path.posix.dirname(folder);
  }

  /** Links followed, and the name spelt as stored. */
  public realPath(location: string): Promise<string | undefined> {
    const normal = this.resolve(path.posix.normalize(location));

    return Promise.resolve(this.stored(normal) ?? normal);
  }

  public readText(location: string): Promise<string | undefined> {
    this.reads.push(location);
    const resolved = this.resolve(location);
    const text = this.contents.get(this.stored(resolved) ?? resolved);

    return Promise.resolve(text === UNREADABLE ? undefined : text);
  }

  public readTextIfPresent(location: string): Promise<string | undefined> {
    this.reads.push(location);
    const resolved = this.resolve(location);
    const text = this.contents.get(this.stored(resolved) ?? resolved);

    return text === UNREADABLE
      ? Promise.reject(new UnreadableFileError('permission was refused'))
      : Promise.resolve(text);
  }
}

/**
 * Files by their path under `/ws`, the one workspace folder; a name that starts with `/` is a file
 * above it, which no search finds.
 */
interface MemoryOptions {
  readonly ignoreCase?: boolean;
  /**
   * Folders that are links, by location, to the folder each leads to. The search does not follow
   * them, as with `search.followSymlinks` off; every other read does, as the disk's own would.
   * A link is listed after the files of its folder, so the order a test sees is fixed.
   */
  readonly links?: Readonly<Record<string, string>>;
  readonly unsearched?: readonly string[];
  /** Folders that are there and cannot be listed. */
  readonly unlistable?: readonly string[];
}

export function memoryFiles(
  files: Readonly<Record<string, string>>,
  options: MemoryOptions = {},
): MemoryFiles {
  return new MemoryFiles(
    new Map(
      Object.entries(files).map(([name, text]) => [
        name.startsWith('/') ? name : `/ws/${name}`,
        text,
      ]),
    ),
    options,
  );
}

/** Every file under a real folder, as a workspace rooted at `/ws`. */
export function filesFromDisk(root: string): MemoryFiles {
  const contents = new Map<string, string>();

  const walk = (directory: string, relative: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const next = `${relative}/${entry.name}`;

      if (entry.isDirectory()) {
        walk(path.join(directory, entry.name), next);
      } else {
        contents.set(next, readFileSync(path.join(directory, entry.name), 'utf8'));
      }
    }
  };

  walk(root, '/ws');
  return new MemoryFiles(contents);
}

/** The hand-written manifests and tool-written locks of `fixtures/workspace`. */
export function fixtureWorkspace(): MemoryFiles {
  return filesFromDisk(path.join(__dirname, '..', 'fixtures', 'workspace'));
}

/**
 * A workspace that is a real folder, read as it is now each time: what a run of uv or Poetry leaves
 * on disk is what the next read sees. Locations are paths with `/` between folders, as the
 * extension's own are. The folders above a project are walked no higher than `top`, the workspace
 * folder unless a test names a temporary folder above it, so no test reads the developer's own
 * folders above the one it made ([the testing standard](../../../../../docs/standards/testing.md#fixtures)).
 */
export class DiskFiles implements WorkspaceFiles {
  private readonly root: string;
  private readonly tops: readonly string[];

  private readonly followLinks: boolean;

  /**
   * `followLinks: false` is the search a workspace's own `search.followSymlinks` turns off; the
   * walk above a project and the reading of members follow links whatever it says.
   */
  public constructor(
    root: string,
    options: { readonly followLinks?: boolean; readonly top?: string } = {},
  ) {
    const top = options.top ?? root;

    this.followLinks = options.followLinks ?? true;

    this.root = slashed(root);
    // By its name and by its real path, as the walk goes up both. `.native`, as `realPath` below
    // is: on Windows the JavaScript one keeps a short (8.3) name, such as a runner's `RUNNER~1`,
    // where the native one gives the long name.
    this.tops = [slashed(top), slashed(realpathSync.native(top))];
  }

  public displayPath(location: string): string {
    return path.posix.relative(this.root, location);
  }

  // Links are followed, as VS Code's search follows them by default; each real folder once.
  public findFiles(): Promise<Found> {
    const locations: string[] = [];
    const seen = new Set<string>();

    const walk = (directory: string): void => {
      const real = realpathSync.native(directory);

      if (seen.has(real)) {
        return;
      }

      seen.add(real);

      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const location = path.posix.join(directory, entry.name);
        const folder = entry.isSymbolicLink()
          ? this.followLinks &&
            statSync(location, { throwIfNoEntry: false })?.isDirectory() === true
          : entry.isDirectory();

        if (folder) {
          walk(location);
        } else {
          locations.push(location);
        }
      }
    };

    walk(this.root);
    return Promise.resolve(sort(locations));
  }

  public join(location: string, ...segments: string[]): string {
    return path.posix.join(location, ...segments);
  }

  public name(location: string): string {
    return path.posix.basename(location);
  }

  public parent(folder: string): string | undefined {
    const above = path.posix.dirname(folder);

    return above === folder || !this.tops.some((top) => isInside(above, top, path.posix))
      ? undefined
      : above;
  }

  public isInWorkspace(location: string): boolean {
    return isInside(location, this.root, path.posix);
  }

  public async isFolder(location: string): Promise<boolean> {
    try {
      return (await stat(location)).isDirectory();
    } catch {
      return false;
    }
  }

  public async listFolder(folder: string): Promise<readonly FolderEntry[]> {
    const entries = await readdir(folder, { withFileTypes: true });

    return Promise.all(
      entries.map(async (entry) => ({
        folder: entry.isSymbolicLink()
          ? await this.isFolder(path.posix.join(folder, entry.name))
          : entry.isDirectory(),
        name: entry.name,
      })),
    );
  }

  public async realPath(location: string): Promise<string | undefined> {
    try {
      return slashed(await realpath(location));
    } catch {
      return undefined;
    }
  }

  // The extension's own reader, so a file's bound is applied as the extension applies it.
  public readText(location: string, maxCharacters: number): Promise<string | undefined> {
    return readTextUpTo(location, maxCharacters);
  }

  public readTextIfPresent(location: string, maxCharacters: number): Promise<string | undefined> {
    return readTextIfPresent(location, maxCharacters);
  }
}
