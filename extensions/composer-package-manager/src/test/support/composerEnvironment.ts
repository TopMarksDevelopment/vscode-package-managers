import { mkdirSync } from 'node:fs';
import path from 'node:path';

/**
 * The environment a suite runs a real Composer with: the process's, with Composer's home, cache and
 * the user's own home all under `scratch`, and nothing of the user's or the runner's Composer
 * configuration. A runner's home can hold a global auth.json with the job's GitHub token (setup-php
 * writes one), which Composer reads where COMPOSER_HOME is unset, and quotes when it refuses it;
 * `COMPOSER_AUTH` and `COMPOSER` would change what each command reads.
 */
export function composerEnvironment(scratch: string): NodeJS.ProcessEnv {
  const user = path.join(scratch, 'user');
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    APPDATA: path.join(user, 'AppData', 'Roaming'),
    COMPOSER_CACHE_DIR: path.join(scratch, 'cache'),
    COMPOSER_HOME: path.join(scratch, 'home'),
    COMPOSER_NO_AUDIT: '1',
    HOME: user,
    LOCALAPPDATA: path.join(user, 'AppData', 'Local'),
    USERPROFILE: user,
    XDG_CACHE_HOME: path.join(user, '.cache'),
    XDG_CONFIG_HOME: path.join(user, '.config'),
    XDG_DATA_HOME: path.join(user, '.local', 'share'),
  };

  delete environment.COMPOSER;
  delete environment.COMPOSER_AUTH;
  mkdirSync(environment.COMPOSER_HOME ?? '', { recursive: true });
  mkdirSync(user, { recursive: true });

  return environment;
}
