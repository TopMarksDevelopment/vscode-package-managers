import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/**
 * The environment every test that runs uv or Poetry gets, so none can reach a network beyond this
 * machine, read the developer's own configuration, or leave anything outside its scratch folder: the
 * home, the caches and the configuration folders are under `scratch`, every `UV_`, `PIP_` and
 * `POETRY_` variable of the developer's is dropped, and a proxy that refuses everything stands
 * between the tool and anything that is not `127.0.0.1`. What the extension itself adds to a run
 * (no build, no environment, no Python download, no keyring) is the runner's job, not this one's.
 */
export function hardened(scratch: string): NodeJS.ProcessEnv {
  const home = path.join(scratch, 'home');
  const kept = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:UV_|PIP_|POETRY_|VIRTUAL_ENV|PYTHON|NETRC|.*_PROXY$)/iu.test(name),
    ),
  );

  mkdirSync(home, { recursive: true });

  return {
    ...kept,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    HOME: home,
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    HTTPS_PROXY: 'http://127.0.0.1:9',
    HTTP_PROXY: 'http://127.0.0.1:9',
    NO_COLOR: '1',
    NO_PROXY: '127.0.0.1,localhost',
    USERPROFILE: home,
    XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    http_proxy: 'http://127.0.0.1:9',
    https_proxy: 'http://127.0.0.1:9',
    no_proxy: '127.0.0.1,localhost',
  };
}

async function versionOf(command: string): Promise<string | undefined> {
  try {
    return (await run(command, ['--version'], { timeout: 60_000 })).stdout.trim().split('\n')[0];
  } catch {
    return undefined;
  }
}

/** The version line of the uv on this machine, or undefined when there is none to ask. */
export function uvVersion(): Promise<string | undefined> {
  return versionOf('uv');
}

/** The version line of the Poetry on this machine, or undefined when there is none to ask. */
export function poetryVersion(): Promise<string | undefined> {
  return versionOf('poetry');
}
