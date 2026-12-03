import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { WorkspaceFiles } from '../../extension/projects';

const EXCLUDED = ['target', 'node_modules', '.git', 'vendor'];

/**
 * A file-system path as these fixtures key their files. The configuration reader builds paths with
 * the host's `path`, so on Windows it asks for `E:\ws\app\.cargo\config.toml` where a fixture says
 * `/ws/app/.cargo/config.toml`; this is the one place that difference is closed, so the reader
 * itself keeps using the host's rules. A POSIX path is returned as it is.
 */
export function posixPath(location: string): string {
  return path.sep === '/'
    ? location
    : location
        .replace(/^[A-Za-z]:/u, '')
        .split(path.sep)
        .join('/');
}

/**
 * In-memory workspace. Locations are POSIX paths under `/ws`, and a path the configuration reader
 * asks for is read as its POSIX form (`posixPath`). `findManifests` skips what the real search skips.
 */
export class MemoryFiles implements WorkspaceFiles {
  public readonly reads: string[] = [];

  public constructor(private readonly contents: ReadonlyMap<string, string>) {}

  public displayPath(location: string): string {
    return posixPath(location).replace(/^\/ws\//u, '');
  }

  public findManifests(): Promise<readonly string[]> {
    return Promise.resolve(
      [...this.contents.keys()].filter(
        (location) =>
          location.endsWith('/Cargo.toml') &&
          !location.split('/').some((segment) => EXCLUDED.includes(segment)),
      ),
    );
  }

  public fsPath(location: string): string {
    return location;
  }

  public join(location: string, ...segments: string[]): string {
    return path.posix.join(location, ...segments);
  }

  public name(location: string): string {
    return path.posix.basename(location);
  }

  public readText(location: string): Promise<string | undefined> {
    const key = posixPath(location);

    this.reads.push(key);
    return Promise.resolve(this.contents.get(key));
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
