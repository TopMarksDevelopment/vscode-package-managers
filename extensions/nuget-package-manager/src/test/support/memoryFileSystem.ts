import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import type { ProjectFileSystem, ProjectWrites } from '../../extension/projects/projectContext';

/**
 * An in-memory project file system using POSIX paths. Reads yield to the event loop so tests can
 * observe how concurrent operations interleave.
 */
export class MemoryFileSystem implements ProjectFileSystem {
  public readonly dirty = new Set<string>();
  public readonly failingWrites = new Set<string>();
  /** Locations whose next write leaves half of the text in the file and then fails, once. */
  public readonly partialWrites = new Set<string>();
  public readonly files: Map<string, string>;
  /**
   * Locations that are symbolic links. A write to one lands in `writesThroughLinks`, standing for
   * the file it points at, which may be outside the workspace; the file itself is left as it was.
   */
  public readonly links = new Set<string>();
  /** Locations whose folder is, once links are followed, outside every workspace folder. */
  public readonly outside = new Set<string>();
  /** Locations that cannot be put back after a failed change. */
  public readonly failingRestores = new Set<string>();
  public readonly writes: string[] = [];
  public readonly writesThroughLinks: string[] = [];

  public constructor(files: Record<string, string> = {}) {
    this.files = new Map(Object.entries(files));
  }

  public static async fromFixture(fixture: string, root = '/repo'): Promise<MemoryFileSystem> {
    const fixtureRoot = path.resolve(__dirname, '../fixtures', fixture);
    const entries = await readdir(fixtureRoot, { recursive: true, withFileTypes: true });
    const files: Record<string, string> = {};

    for (const entry of entries.filter((candidate) => candidate.isFile())) {
      const absolute = path.join(entry.parentPath, entry.name);
      const relative = path.relative(fixtureRoot, absolute).split(path.sep).join('/');
      files[`${root}/${relative}`] = await readFile(absolute, 'utf8');
    }

    return new MemoryFileSystem(files);
  }

  public displayPath(location: string): string {
    return location.replace(/^\/repo\//u, '');
  }

  public hasUnsavedChanges(location: string): boolean {
    return this.dirty.has(location);
  }

  /** The family writer's refusals, in its order and words. */
  public writeRefusal(location: string): Promise<string | undefined> {
    const name = path.posix.basename(location);

    if (this.links.has(location)) {
      return Promise.resolve(
        `${name} is a symbolic link, so nothing is written to it. Edit the file it points at.`,
      );
    }

    if (this.outside.has(location)) {
      return Promise.resolve(
        `${name} is not inside a workspace folder once links are followed, so this view does not write it.`,
      );
    }

    return Promise.resolve(
      this.dirty.has(location)
        ? `${name} has unsaved changes. Save or revert them first.`
        : undefined,
    );
  }

  /** Keeps each file as it was before its first write, and puts every one back on `restore`. */
  public startWrites(): ProjectWrites {
    const kept = new Map<string, string | undefined>();

    return {
      write: async (location, text) => {
        if (!kept.has(location)) {
          kept.set(location, this.files.get(location));
        }

        await this.writeText(location, text);
      },
      restore: () => {
        const failures: string[] = [];

        for (const [location, text] of [...kept].reverse()) {
          if (this.failingRestores.has(location)) {
            failures.push(path.posix.basename(location));
          } else if (text === undefined) {
            this.files.delete(location);
          } else {
            this.files.set(location, text);
          }
        }

        return failures.length > 0
          ? Promise.reject(new Error(`${failures.join(', ')} could not be put back as it was.`))
          : Promise.resolve();
      },
    };
  }

  public join(directory: string, name: string): string {
    return path.posix.join(directory, name);
  }

  public parentDirectory(location: string): string | undefined {
    return location === '/' ? undefined : path.posix.dirname(location);
  }

  public async readText(location: string): Promise<string | undefined> {
    await new Promise((resolve) => setImmediate(resolve));
    return this.files.get(location);
  }

  public async writeText(location: string, text: string): Promise<void> {
    await new Promise((resolve) => setImmediate(resolve));

    if (this.failingWrites.has(location)) {
      throw new Error(`Simulated write failure for ${location}`);
    }

    if (this.partialWrites.delete(location)) {
      this.files.set(location, text.slice(0, Math.floor(text.length / 2)));
      throw new Error(`Simulated partial write for ${location}`);
    }

    if (this.links.has(location)) {
      this.writesThroughLinks.push(location);
      return;
    }

    this.writes.push(location);
    this.files.set(location, text);
  }

  public text(location: string): string {
    const text = this.files.get(location);

    if (text === undefined) {
      throw new Error(`No file at ${location}`);
    }

    return text;
  }
}
