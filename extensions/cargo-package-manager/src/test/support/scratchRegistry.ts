import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CommandRunner } from '../../../../../src/family/extension/commandRunner';
import { createCargoRunner } from '../../extension/cargoRunner';
import { discoverProjects } from '../../extension/projects';
import type { ProjectSummary } from '../../shared/model';
import { CargoConfiguration } from '../../extension/config';
import { filesFromDisk } from './files';

/** Where a crate's file is in an index: `1/a`, `2/ab`, `3/a/abc`, then `se/rd/serde`. */
function indexFile(name: string): string {
  return name.length <= 2
    ? `${String(name.length)}/${name}`
    : name.length === 3
      ? `3/${name[0]}/${name}`
      : `${name.slice(0, 2)}/${name.slice(2, 4)}/${name}`;
}

const CHECKSUM = 'a'.repeat(64);

/**
 * A scratch folder with a `local-registry` source that Cargo reads from disk, so real `cargo add`,
 * `remove` and `update` run with no network and no crates.io. `CARGO_HOME` is a scratch folder too,
 * so the developer's own configuration is neither read nor changed. `work/` is the workspace.
 */
export class ScratchCargo {
  public readonly root = mkdtempSync(path.join(tmpdir(), 'cargo-changes-'));
  public readonly work = path.join(this.root, 'work');

  public constructor(crates: Readonly<Record<string, readonly string[]>>) {
    mkdirSync(path.join(this.root, 'home'));
    mkdirSync(path.join(this.work, '.cargo'), { recursive: true });
    writeFileSync(
      path.join(this.work, '.cargo', 'config.toml'),
      '[source.crates-io]\nreplace-with = "local"\n[source.local]\nlocal-registry = "../lr"\n',
    );

    for (const [name, versions] of Object.entries(crates)) {
      const file = path.join(this.root, 'lr', 'index', indexFile(name));

      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(
        file,
        versions
          .map((version) =>
            JSON.stringify({
              cksum: CHECKSUM,
              deps: [],
              features: {},
              name,
              vers: version,
              yanked: false,
            }),
          )
          .join('\n') + '\n',
      );

      for (const version of versions) {
        writeFileSync(path.join(this.root, 'lr', `${name}-${version}.crate`), 'x');
      }
    }
  }

  /** Writes files under `work/`, creating folders. */
  public write(files: Readonly<Record<string, string>>): void {
    for (const [name, text] of Object.entries(files)) {
      const location = path.join(this.work, name);

      mkdirSync(path.dirname(location), { recursive: true });
      writeFileSync(location, text);
    }
  }

  /**
   * A runner for the Cargo on this machine, with the scratch `CARGO_HOME`. Offline unless a test
   * talks to a server on this machine.
   */
  public runner(offline = true): CommandRunner {
    return createCargoRunner({
      environment: () => ({
        ...process.env,
        CARGO_HOME: path.join(this.root, 'home'),
        ...(offline ? { CARGO_NET_OFFLINE: 'true' } : {}),
      }),
      workspaceFolders: () => [this.work],
    });
  }

  /** The folder a project's `Cargo.toml` (as discovery names it, under `/ws`) is really in. */
  public directoryOf(project: ProjectSummary): string {
    return path.dirname(path.join(this.work, project.uri.replace(/^\/ws\//u, '')));
  }

  /** Reads the workspace as the extension does, from what is on disk now. */
  public async projects(): Promise<readonly ProjectSummary[]> {
    const configuration = new CargoConfiguration({
      cargoHome: path.join(this.root, 'home'),
      files: { readText: () => Promise.resolve(undefined) },
      relative: (location) => location,
      trusted: false,
    });

    return (await discoverProjects(filesFromDisk(this.work), configuration)).projects;
  }

  public dispose(): void {
    rmSync(this.root, { force: true, recursive: true });
  }
}
