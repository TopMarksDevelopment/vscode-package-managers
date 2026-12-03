import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { itGivesNoPathEntryInTheWorkspace } from '../../../../src/family/test/support/pathEntries';
import { dotnetEnvironment, runDotnet } from '../extension/sources/dotnetRunner';

/** Node stands in for dotnet: it is run the same way, without a shell, with arguments after its own. */
const run = (script: string, ...rest: string[]): Promise<string> =>
  runDotnet(process.execPath, ['-e', script, ...rest], {
    workingDirectory: process.cwd(),
    workspaceFolders: [],
  });

describe('dotnetEnvironment', () => {
  itGivesNoPathEntryInTheWorkspace('dotnet', dotnetEnvironment);

  it('asks for English output and no logo, and keeps cmd.exe out of the project folder', () => {
    const started = dotnetEnvironment(
      { Path: String.raw`C:\Windows` },
      'win32',
      String.raw`C:\ws`,
      [],
    );

    assert.ok('env' in started);
    assert.equal(started.env.DOTNET_CLI_UI_LANGUAGE, 'en-US');
    assert.equal(started.env.DOTNET_NOLOGO, '1');
    assert.equal(started.env.NoDefaultCurrentDirectoryInExePath, '1');
  });
});

describe('runDotnet', () => {
  it('gives what the tool printed', async () => {
    assert.equal((await run('process.stdout.write("listed")')).trim(), 'listed');
  });

  it('does not repeat the command line of a failed command, which holds the address added', async () => {
    const address = 'https://deploy:s3cret@pkgs.example.test/org/s3cret/index.json?apikey=s3cret';

    await assert.rejects(run('process.exit(3)', address), (error: Error) => {
      assert.match(error.message, /^dotnet failed with exit code 3\./u);
      assert.match(error.message, /exit code 3/u);
      assert.doesNotMatch(error.message, /s3cret|deploy|apikey|pkgs\.example/u);
      return true;
    });
  });

  it('reduces an address the tool printed to its host', async () => {
    await assert.rejects(
      run(
        'console.error("Unable to load the service index for source https://u:s3cret@pkgs.example.test/v3/index.json?token=s3cret."); process.exit(1)',
      ),
      (error: Error) => {
        assert.match(error.message, /service index for source pkgs\.example\.test/u);
        assert.doesNotMatch(error.message, /s3cret|token/u);
        return true;
      },
    );
  });

  it('says a program that cannot be started could not run, without a command line', async () => {
    await assert.rejects(
      runDotnet(
        'top-marks-no-such-program',
        ['nuget', 'add', 'source', 'https://x:s3cret@a.test/'],
        { workingDirectory: process.cwd(), workspaceFolders: [] },
      ),
      (error: Error) => {
        assert.match(error.message, /^dotnet nuget add source could not run: /u);
        assert.doesNotMatch(error.message, /s3cret/u);
        return true;
      },
    );
  });

  it('gives dotnet a PATH without the entries of every workspace folder', async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), 'top marks nuget workspace '));
    const kept = path.resolve(tmpdir(), 'top marks nuget elsewhere');

    try {
      const printed = await runDotnet(process.execPath, ['-e', 'console.log(process.env.PATH)'], {
        environment: { PATH: [path.join(workspace, 'tools'), '.', kept].join(path.delimiter) },
        workingDirectory: workspace,
        workspaceFolders: [workspace],
      });

      assert.equal(printed.trim(), kept);
    } finally {
      rmSync(workspace, { force: true, recursive: true });
    }
  });

  it('starts nothing when no PATH entry outside the workspace is left', async () => {
    await assert.rejects(
      runDotnet(process.execPath, ['-e', 'console.log("started")'], {
        environment: { PATH: '' },
        workingDirectory: process.cwd(),
        workspaceFolders: [],
      }),
      /Nothing was run: no folder on the PATH/u,
    );
  });
});
