import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** The version line of the Go on this machine, or undefined when there is none to ask. */
export async function goVersion(): Promise<string | undefined> {
  const scratch = mkdtempSync(path.join(tmpdir(), 'go-version-'));

  try {
    switchTelemetryOff(scratch);

    return (await run('go', ['version'], { env: hardened(scratch) })).stdout.trim();
  } catch {
    return undefined;
  } finally {
    removeScratch(scratch);
  }
}

/**
 * Go writes its local telemetry counters into the home folder as it exits, so a file can arrive
 * while the folder is being removed. It is a scratch folder under the temporary directory, so one
 * that cannot be removed is left to the system rather than failing a test.
 */
function removeScratch(folder: string): void {
  try {
    rmSync(folder, { force: true, maxRetries: 10, recursive: true, retryDelay: 100 });
  } catch {
    // Left in the temporary directory.
  }
}

/** Go counts its own use in the user-config folder unless its mode there is `off`. */
function switchTelemetryOff(scratch: string): void {
  const folder = path.join(scratch, 'home', '.config', 'go', 'telemetry');

  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'mode'), 'off 2024-01-01\n');
}

/**
 * The environment every test that runs Go gets, so none can reach a network, switch toolchain or
 * read the developer's own configuration: a folder stands in for the proxy (or none is allowed),
 * `GOTOOLCHAIN=local` stops a `go` line from downloading a Go, and the module cache, build cache
 * and home are scratch folders. `GOENV=off` ignores the user's `go env` file, and `GOAUTH=off` and
 * a `NETRC` that is not there mean no credential is read.
 */
export function hardened(scratch: string, proxy = 'off'): NodeJS.ProcessEnv {
  return {
    GOAUTH: 'off',
    GOCACHE: path.join(scratch, 'cache'),
    GOENV: 'off',
    // A module cache is read-only unless told otherwise, and a test must be able to remove its own.
    GOFLAGS: '-modcacherw',
    GOMODCACHE: path.join(scratch, 'modcache'),
    GONOSUMDB: '',
    GOPATH: path.join(scratch, 'gopath'),
    GOPRIVATE: '',
    GOPROXY: proxy,
    GOSUMDB: 'off',
    GOTOOLCHAIN: 'local',
    HOME: path.join(scratch, 'home'),
    XDG_CONFIG_HOME: path.join(scratch, 'home', '.config'),
    NETRC: path.join(scratch, 'no-netrc'),
    PATH: process.env.PATH ?? '',
    ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot ?? '' } : {}),
  };
}

export interface GoResult {
  readonly code: number;
  readonly output: string;
}

/** A scratch folder to run Go in, removed with `dispose`. */
export class ScratchGo {
  public readonly root = mkdtempSync(path.join(tmpdir(), 'go-real-'));

  public constructor(private readonly proxy = 'off') {
    switchTelemetryOff(this.root);
  }

  public get env(): NodeJS.ProcessEnv {
    return hardened(this.root, this.proxy);
  }

  /** A folder to use as a module's, with the files it is given. */
  public project(name: string, files: Readonly<Record<string, string>>): string {
    const folder = path.join(this.root, name);
    mkdirSync(folder, { recursive: true });

    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
      writeFileSync(path.join(folder, file), text);
    }

    return folder;
  }

  /** Runs `go <args>` in a folder; the outcome is Go's own, whatever it was. */
  public async go(folder: string, args: readonly string[]): Promise<GoResult> {
    try {
      const { stderr, stdout } = await run('go', [...args], {
        cwd: folder,
        env: this.env,
        maxBuffer: 16 * 1024 * 1024,
      });

      return { code: 0, output: `${stdout}${stderr}` };
    } catch (error) {
      const failure = error as { code?: unknown; stderr?: string; stdout?: string };

      return {
        code: typeof failure.code === 'number' ? failure.code : 1,
        output: `${failure.stdout ?? ''}${failure.stderr ?? ''}`,
      };
    }
  }

  public dispose(): void {
    removeScratch(this.root);
  }
}
