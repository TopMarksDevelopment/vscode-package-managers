import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { readTextUpTo } from '../../../../../src/family/extension/fileText';
import type { WorkspaceFiles } from '../../extension/projects';

const EXCLUDED = ['node_modules', '.git', 'vendor', 'testdata'];

/**
 * In-memory workspace. Locations are POSIX paths under `/ws`, which is the one workspace folder,
 * and `findFiles` skips what the real search skips. Every read is recorded, so a test can say what
 * was never opened.
 */
export class MemoryFiles implements WorkspaceFiles {
  public readonly reads: string[] = [];

  public constructor(private readonly contents: ReadonlyMap<string, string>) {}

  public displayPath(location: string): string {
    return location.replace(/^\/ws\//u, '');
  }

  public findFiles(): Promise<{ goMods: readonly string[]; goWorks: readonly string[] }> {
    const found = (name: string): string[] =>
      [...this.contents.keys()].filter(
        (location) =>
          location.endsWith(`/${name}`) &&
          location.startsWith('/ws/') &&
          !location.split('/').some((segment) => EXCLUDED.includes(segment)),
      );

    return Promise.resolve({ goMods: found('go.mod'), goWorks: found('go.work') });
  }

  public folders(): readonly string[] {
    return ['/ws'];
  }

  public join(location: string, ...segments: string[]): string {
    return path.posix.join(location, ...segments);
  }

  public name(location: string): string {
    return path.posix.basename(location);
  }

  public readText(location: string): Promise<string | undefined> {
    this.reads.push(location);
    return Promise.resolve(this.contents.get(location));
  }
}

export function memoryFiles(files: Readonly<Record<string, string>>): MemoryFiles {
  return new MemoryFiles(
    new Map(Object.entries(files).map(([name, text]) => [`/ws/${name}`, text])),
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

/**
 * A path with `/` between its folders, as the extension's own locations are (a URI's path). Discovery
 * tests that a `use` stays inside a workspace folder by that separator, so a Windows path with `\`
 * would never be inside one and no `go.work` member would be found. Node reads such a path on
 * Windows as it reads the native one. A POSIX path is returned as it is.
 */
function slashed(location: string): string {
  return path.sep === '/' ? location : location.split(path.sep).join('/');
}

/**
 * A workspace that is a real folder, read as it is now each time: what a run of Go leaves on disk is
 * what the next read sees. Locations are paths written as `slashed` writes them; it skips what the
 * real search skips.
 */
export class DiskFiles implements WorkspaceFiles {
  private readonly root: string;

  public constructor(root: string) {
    this.root = slashed(root);
  }

  public displayPath(location: string): string {
    return path.relative(this.root, location).split(path.sep).join('/');
  }

  public findFiles(): Promise<{ goMods: readonly string[]; goWorks: readonly string[] }> {
    const goMods: string[] = [];
    const goWorks: string[] = [];

    const walk = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const location = path.posix.join(directory, entry.name);

        if (entry.isDirectory()) {
          if (!EXCLUDED.includes(entry.name)) {
            walk(location);
          }
        } else if (entry.name === 'go.mod') {
          goMods.push(location);
        } else if (entry.name === 'go.work') {
          goWorks.push(location);
        }
      }
    };

    walk(this.root);

    return Promise.resolve({ goMods, goWorks });
  }

  public folders(): readonly string[] {
    return [this.root];
  }

  public join(location: string, ...segments: string[]): string {
    return path.posix.join(location, ...segments);
  }

  public name(location: string): string {
    return path.posix.basename(location);
  }

  // The extension's own reader, so a file's bound is applied as the extension applies it.
  public readText(location: string, maxCharacters: number): Promise<string | undefined> {
    return readTextUpTo(location, maxCharacters);
  }
}
