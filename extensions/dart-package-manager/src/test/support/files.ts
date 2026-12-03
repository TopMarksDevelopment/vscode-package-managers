import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { WorkspaceFiles } from '../../extension/projects';

/** The folders the real search leaves out (see `workspaceFiles.ts`). */
export const EXCLUDED = [
  '.dart_tool',
  'build',
  '.pub-cache',
  '.pub',
  'node_modules',
  '.git',
  '.symlinks',
  '.plugin_symlinks',
  'ephemeral',
];

type Found = Awaited<ReturnType<WorkspaceFiles['findFiles']>>;

function sort(locations: readonly string[]): Found {
  return {
    pubspecs: locations.filter(
      (location) =>
        path.posix.basename(location) === 'pubspec.yaml' &&
        !location.split('/').some((segment) => EXCLUDED.includes(segment)),
    ),
  };
}

/**
 * In-memory workspace. Locations are POSIX paths under `/ws`, which is the one workspace folder,
 * and `findFiles` skips what the real search skips. Every read is recorded, so a test can say what
 * was never opened.
 */
export class MemoryFiles implements WorkspaceFiles {
  public readonly reads: string[] = [];

  public constructor(private readonly contents: ReadonlyMap<string, string>) {}

  public displayPath(location: string): string {
    return location.replace(/^\/ws\/?/u, '');
  }

  public findFiles(): Promise<Found> {
    return Promise.resolve(
      sort([...this.contents.keys()].filter((location) => location.startsWith('/ws/'))),
    );
  }

  public join(location: string, ...segments: string[]): string {
    return path.posix.join(location, ...segments);
  }

  public readText(location: string, maxCharacters: number): Promise<string | undefined> {
    this.reads.push(location);
    return Promise.resolve(this.contents.get(location)?.slice(0, maxCharacters + 1));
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
