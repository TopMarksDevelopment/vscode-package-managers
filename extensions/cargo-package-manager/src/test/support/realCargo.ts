import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** The version of the Cargo on this machine, or undefined when there is none to ask. */
export async function cargoVersion(): Promise<string | undefined> {
  try {
    return (await run('cargo', ['--version'])).stdout.trim();
  } catch {
    return undefined;
  }
}

/** One crate version a scratch registry holds, and the `rust-version` it declares, when it does. */
export interface CrateVersion {
  readonly rustVersion?: string;
  readonly version: string;
}

/**
 * A directory source on disk: Cargo reads each `<name>-<version>/` folder as a published crate, so
 * a requirement can be put to real Cargo with no network and no registry. `CARGO_HOME` is a scratch
 * folder, so the developer's own configuration is neither read nor changed.
 */
export class ScratchWorkspace {
  public readonly root = mkdtempSync(path.join(tmpdir(), 'cargo-real-'));

  public constructor(
    private readonly crate: string,
    versions: readonly CrateVersion[],
  ) {
    mkdirSync(path.join(this.root, 'home'));
    mkdirSync(path.join(this.root, 'project', '.cargo'), { recursive: true });
    mkdirSync(path.join(this.root, 'project', 'src'));
    writeFileSync(path.join(this.root, 'project', 'src', 'lib.rs'), '');
    writeFileSync(
      path.join(this.root, 'project', '.cargo', 'config.toml'),
      '[source.crates-io]\nreplace-with = "vendored"\n[source.vendored]\ndirectory = "../registry"\n',
    );

    for (const version of versions) {
      this.publish(version);
    }
  }

  public publish({ rustVersion, version }: CrateVersion): void {
    const folder = path.join(this.root, 'registry', `${this.crate}-${version}`);

    mkdirSync(path.join(folder, 'src'), { recursive: true });
    writeFileSync(
      path.join(folder, 'Cargo.toml'),
      `[package]\nname = "${this.crate}"\nversion = "${version}"\nedition = "2021"\n${rustVersion ? `rust-version = "${rustVersion}"\n` : ''}`,
    );
    writeFileSync(path.join(folder, 'src', 'lib.rs'), '');
    writeFileSync(path.join(folder, '.cargo-checksum.json'), '{"files":{},"package":null}');
  }

  public yank(version: string): void {
    rmSync(path.join(this.root, 'registry', `${this.crate}-${version}`), {
      force: true,
      recursive: true,
    });
  }

  /** Writes the project's manifest, from the lines of its `[package]` and `[dependencies]`. */
  public manifest(requirement: string, packageLines: readonly string[] = []): void {
    writeFileSync(
      path.join(this.root, 'project', 'Cargo.toml'),
      `[package]\nname = "project"\nversion = "0.1.0"\nedition = "2021"\n${packageLines.map((line) => `${line}\n`).join('')}[dependencies]\n${this.crate} = ${JSON.stringify(requirement)}\n`,
    );
  }

  /** Runs `cargo <args>` in the project; the outcome is Cargo's own, whatever it was. */
  public async cargo(
    args: readonly string[],
  ): Promise<{ readonly code: number; readonly output: string }> {
    try {
      const { stderr, stdout } = await run('cargo', [...args], {
        cwd: path.join(this.root, 'project'),
        env: {
          ...process.env,
          CARGO_HOME: path.join(this.root, 'home'),
          CARGO_NET_OFFLINE: 'true',
          CARGO_TERM_COLOR: 'never',
        },
        timeout: 60_000,
      });

      return { code: 0, output: stdout + stderr };
    } catch (error) {
      const failed = error as { code?: number; stderr?: string; stdout?: string };

      return { code: failed.code ?? 1, output: `${failed.stdout ?? ''}${failed.stderr ?? ''}` };
    }
  }

  /** The version Cargo locked for the crate, read from the `Cargo.lock` it wrote. */
  public lockedVersion(lock: string): string | undefined {
    return new RegExp(`name = "${this.crate}"\\nversion = "([^"]+)"`, 'u').exec(lock)?.[1];
  }

  public get project(): string {
    return path.join(this.root, 'project');
  }

  public dispose(): void {
    rmSync(this.root, { force: true, recursive: true });
  }
}

/** What Cargo made of a requirement: the versions it matches, or that it refused to read it. */
export type RequirementAnswer =
  { readonly matches: readonly string[] } | { readonly invalid: true };

/**
 * Asks real Cargo which of `versions` a requirement matches, offline. Cargo locks the highest
 * match, so the matching set is found by taking that one away and asking again until nothing is
 * left. Newest first, as Cargo prefers them.
 */
export async function matchesAccordingToCargo(
  requirement: string,
  versions: readonly string[],
): Promise<RequirementAnswer> {
  const workspace = new ScratchWorkspace(
    'foo',
    versions.map((version) => ({ version })),
  );
  const found: string[] = [];

  try {
    workspace.manifest(requirement);

    for (;;) {
      rmSync(path.join(workspace.project, 'Cargo.lock'), { force: true });
      const { code, output } = await workspace.cargo(['generate-lockfile']);

      if (code !== 0) {
        if (/failed to select a version|no matching package/u.test(output)) {
          return { matches: found };
        }

        if (/failed to parse|invalid|unexpected|expected/u.test(output)) {
          return { invalid: true };
        }

        throw new Error(`Cargo said something unexpected for ${requirement}: ${output}`);
      }

      const lock = readFileSync(path.join(workspace.project, 'Cargo.lock'), 'utf8');
      const locked = workspace.lockedVersion(lock);

      if (!locked) {
        throw new Error(`Cargo.lock holds no foo for ${requirement}`);
      }

      found.push(locked);
      workspace.yank(locked);
    }
  } finally {
    workspace.dispose();
  }
}
