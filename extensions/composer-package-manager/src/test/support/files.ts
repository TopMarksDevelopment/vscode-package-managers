import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { WorkspaceFiles } from '../../extension/projects';

const EXCLUDED = ['node_modules', '.git', 'out', 'dist', 'build', 'coverage'];

/**
 * In-memory workspace. Locations are POSIX paths. `excludeVendor` mirrors the file search's own
 * vendor exclusion, which VS Code applies before discovery's rule runs.
 */
export class MemoryFiles implements WorkspaceFiles {
  public constructor(
    private readonly contents: ReadonlyMap<string, string>,
    private readonly excludeVendor = false,
  ) {}

  public displayPath(location: string): string {
    return location.replace(/^\/ws\//u, '');
  }

  public findManifests(): Promise<readonly string[]> {
    const excluded = this.excludeVendor ? [...EXCLUDED, 'vendor'] : EXCLUDED;

    return Promise.resolve(
      [...this.contents.keys()].filter(
        (location) =>
          location.endsWith('/composer.json') &&
          !location.split('/').some((segment) => excluded.includes(segment)),
      ),
    );
  }

  public join(location: string, ...segments: string[]): string {
    return path.posix.join(location, ...segments);
  }

  public name(location: string): string {
    return path.posix.basename(location);
  }

  public readText(location: string): Promise<string | undefined> {
    return Promise.resolve(this.contents.get(location));
  }
}

/** Every file under a real folder, as a workspace rooted at `/ws`. */
export function filesFromDisk(root: string, excludeVendor = false): MemoryFiles {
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
  return new MemoryFiles(contents, excludeVendor);
}
