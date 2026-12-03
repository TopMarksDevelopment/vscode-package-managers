import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  addSourceArguments,
  removeSourceArguments,
  sourceStateArguments,
} from '../extension/sources/dotnetArguments';
import {
  changeWorkspaceConfig,
  createWorkspaceConfig,
} from '../extension/sources/workspaceConfigFile';

/** Whether creating a link failed because the system refuses it, as Windows does without Developer Mode. */
const linksRefused = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && (error.code === 'EPERM' || error.code === 'EACCES');

describe('createWorkspaceConfig', () => {
  let directory: string;
  const write = async (location: string, text: string): Promise<void> => {
    writeFileSync(location, text);
    await Promise.resolve();
  };

  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'top-marks-nuget-config-'));
  });

  afterEach(() => {
    rmSync(directory, { force: true, recursive: true });
  });

  it('writes an empty NuGet.Config in the folder and says where', async () => {
    const created = await createWorkspaceConfig(directory, write);

    assert.equal(created, path.join(directory, 'NuGet.Config'));
    assert.match(readFileSync(created, 'utf8'), /<packageSources \/>/u);
  });

  it('writes nothing through a link a repository put there, which would write to its target', async function () {
    const target = path.join(directory, 'elsewhere', 'authorized_keys');
    mkdirSync(path.dirname(target));

    try {
      symlinkSync(target, path.join(directory, 'NuGet.Config'));
    } catch (error) {
      // Windows refuses links to a user without Developer Mode; CI's runners can make them.
      if (linksRefused(error)) {
        this.skip();
      }

      throw error;
    }

    await assert.rejects(createWorkspaceConfig(directory, write), /symbolic link/u);
    assert.throws(() => readFileSync(target), /ENOENT/u);
  });
});

describe('changeWorkspaceConfig', () => {
  let directory: string;
  let config: string;
  let target: string;
  let runs: (readonly string[])[];
  const run = (arguments_: readonly string[]): Promise<string> => {
    runs.push(arguments_);
    return Promise.resolve('');
  };
  // Every `dotnet nuget` command that takes `--configfile`.
  const commands: Record<string, (configFile: string) => string[]> = {
    add: (configFile) =>
      addSourceArguments('https://feed.example.test/v3/index.json', 'team', configFile),
    disable: (configFile) => sourceStateArguments(false, 'team', configFile),
    enable: (configFile) => sourceStateArguments(true, 'team', configFile),
    remove: (configFile) => removeSourceArguments('team', configFile),
  };

  beforeEach(function () {
    directory = mkdtempSync(path.join(tmpdir(), 'top-marks-nuget-config-'));
    config = path.join(directory, 'NuGet.Config');
    target = path.join(directory, 'elsewhere', 'NuGet.Config');
    mkdirSync(path.dirname(target));
    writeFileSync(target, '<configuration />');
    runs = [];
  });

  afterEach(() => {
    rmSync(directory, { force: true, recursive: true });
  });

  function linkConfig(context: Mocha.Context): void {
    try {
      symlinkSync(target, config);
    } catch (error) {
      // Windows refuses links to a user without Developer Mode; CI's runners can make them.
      if (linksRefused(error)) {
        context.skip();
      }

      throw error;
    }
  }

  it('runs dotnet on a NuGet.Config that is a file', async () => {
    writeFileSync(config, '<configuration />');

    for (const [command, toArguments] of Object.entries(commands)) {
      await changeWorkspaceConfig(config, toArguments, run);
      assert.deepEqual(runs.at(-1), toArguments(config), command);
    }
  });

  it('starts no dotnet on a NuGet.Config that is a symbolic link, for every command', async function () {
    linkConfig(this);

    for (const [command, toArguments] of Object.entries(commands)) {
      await assert.rejects(
        changeWorkspaceConfig(config, toArguments, run),
        {
          message: `${config} is a symbolic link, so nothing is written to it. Edit the file it points at.`,
        },
        command,
      );
    }

    assert.deepEqual(runs, []);
    assert.equal(readFileSync(target, 'utf8'), '<configuration />');
  });
});
