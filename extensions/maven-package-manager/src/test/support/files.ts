import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { readTextUpTo } from '../../../../../src/family/extension/fileText';
import type { HttpClient, HttpResponse } from '../../../../../src/family/extension/http';
import { isSymbolicLink } from '../../../../../src/family/extension/symbolicLink';
import { isInsideWorkspaceFolder } from '../../../../../src/family/extension/workspaceFolder';
import type { WorkspaceFiles } from '../../extension/files';

const EXCLUDED = new Set(['.git', 'node_modules', 'target', '.mvn']);

/**
 * In-memory workspace. Locations are POSIX paths under `/ws`, which is the one workspace folder;
 * `links` are locations that are symbolic links, which are never readable. Every read is recorded,
 * so a test can say what was never opened.
 */
export class MemoryFiles implements WorkspaceFiles {
  public readonly reads: string[] = [];

  public constructor(
    private readonly contents: ReadonlyMap<string, string>,
    private readonly links: ReadonlySet<string> = new Set(),
  ) {}

  public displayPath(location: string): string {
    return location.replace(/^\/ws\//u, '');
  }

  public findPoms(max: number): Promise<string[]> {
    return Promise.resolve(
      [...this.contents.keys()]
        .filter(
          (location) =>
            location.startsWith('/ws/') &&
            path.posix.basename(location) === 'pom.xml' &&
            !location.split('/').some((segment) => EXCLUDED.has(segment)),
        )
        .sort()
        .slice(0, max),
    );
  }

  public isReadable(location: string): Promise<boolean> {
    const inside = location.startsWith('/ws/') && path.posix.normalize(location) === location;
    const linked = [...this.links].some(
      (link) => location === link || location.startsWith(`${link}/`),
    );

    return Promise.resolve(inside && !linked);
  }

  public join(location: string, relative: string): string {
    return path.posix.join(path.posix.dirname(location), relative);
  }

  public readText(location: string, maxCharacters: number): Promise<string | undefined> {
    this.reads.push(location);
    const text = this.contents.get(location);
    return Promise.resolve(text === undefined ? undefined : text.slice(0, maxCharacters + 1));
  }
}

/** Every file under a fixture folder, keyed as `/ws/<relative path>`. */
export function fixtureWorkspace(folder: string): Map<string, string> {
  const contents = new Map<string, string>();
  const walk = (current: string): void => {
    for (const name of readdirSync(current)) {
      const full = path.join(current, name);

      if (statSync(full).isDirectory()) {
        walk(full);
      } else {
        contents.set(
          `/ws/${path.relative(folder, full).split(path.sep).join('/')}`,
          readFileSync(full, 'utf8'),
        );
      }
    }
  };

  walk(folder);
  return contents;
}

/**
 * Maven Central, answered from memory by the path of each POM. Every request is recorded with its
 * options; anything not listed is a 404.
 */
export class FakeCentral {
  public readonly requests: { readonly options: unknown; readonly url: string }[] = [];
  private readonly poms = new Map<string, string>();
  private readonly failures = new Map<string, number>();

  /** `coordinates` is `group:artifact:version`. */
  public add(coordinates: string, text: string): this {
    this.poms.set(pomUrl(coordinates), text);
    return this;
  }

  /** Answers this POM with an HTTP failure (500, say) instead of the POM or a 404. */
  public fail(coordinates: string, status: number): this {
    this.failures.set(pomUrl(coordinates), status);
    return this;
  }

  public readonly client: HttpClient = (url, options) => {
    this.requests.push({ options, url });
    const text = this.poms.get(url);
    const failure = this.failures.get(url);
    const response: HttpResponse =
      failure !== undefined
        ? {
            json: () => Promise.reject(new Error('no body')),
            status: failure,
            text: () => Promise.resolve(''),
          }
        : text === undefined
          ? {
              json: () => Promise.reject(new Error('no body')),
              status: 404,
              text: () => Promise.resolve(''),
            }
          : {
              json: () => Promise.reject(new Error('not JSON')),
              status: 200,
              text: () => Promise.resolve(text),
            };

    return Promise.resolve(response);
  };
}

function pomUrl(coordinates: string): string {
  const [groupId = '', artifactId = '', version = ''] = coordinates.split(':');
  return `https://repo.maven.apache.org/maven2/${groupId.replaceAll('.', '/')}/${artifactId}/${version}/${artifactId}-${version}.pom`;
}

/** The four remote POMs of the reactor fixture, as Central would serve them. */
export function fixtureCentral(remoteFolder: string): FakeCentral {
  const central = new FakeCentral();

  for (const [file, coordinates] of [
    ['company-parent-4.pom', 'org.example.remote:company-parent:4'],
    ['example-bom-3.1.pom', 'org.example.remote:example-bom:3.1'],
    ['bom-parent-1.0.pom', 'org.example.remote:bom-parent:1.0'],
    ['second-bom-1.0.pom', 'org.example.remote:second-bom:1.0'],
  ] as const) {
    central.add(coordinates, readFileSync(path.join(remoteFolder, file), 'utf8'));
  }

  return central;
}

/**
 * A workspace on disk, for the change tests: locations are file-system paths under `root`, the one
 * workspace folder, and links and folders are checked as the extension checks them.
 */
export class DiskFiles implements WorkspaceFiles {
  public constructor(private readonly root: string) {}

  public displayPath(location: string): string {
    return path.relative(this.root, location).split(path.sep).join('/');
  }

  public findPoms(max: number): Promise<string[]> {
    const found: string[] = [];
    const walk = (folder: string): void => {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        const full = path.join(folder, entry.name);

        if (entry.isDirectory() && !EXCLUDED.has(entry.name)) {
          walk(full);
        } else if (entry.name === 'pom.xml') {
          found.push(full);
        }
      }
    };

    walk(this.root);
    return Promise.resolve(found.sort().slice(0, max));
  }

  public async isReadable(location: string): Promise<boolean> {
    return (
      (await isInsideWorkspaceFolder(location, [this.root])) && !(await isSymbolicLink(location))
    );
  }

  public join(location: string, relative: string): string {
    return path.join(path.dirname(location), ...relative.split('/'));
  }

  public readText(location: string, maxCharacters: number): Promise<string | undefined> {
    return readTextUpTo(location, maxCharacters);
  }
}
