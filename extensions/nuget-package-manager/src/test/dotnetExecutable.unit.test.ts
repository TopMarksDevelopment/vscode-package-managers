import assert from 'node:assert/strict';

import { DOTNET_PATH_SETTING, resolveDotnet } from '../extension/sources/dotnetExecutable';

const files = (...locations: string[]): ((location: string) => boolean) => {
  return (location) => locations.includes(location);
};

describe('resolveDotnet', () => {
  it('finds dotnet on the PATH and hands back where, so nothing is left to the launcher', () => {
    assert.deepEqual(
      resolveDotnet({
        workspaceFolders: [],
        configured: 'dotnet',
        environment: { PATH: '/usr/local/bin:/usr/share/dotnet' },
        isFile: files('/usr/share/dotnet/dotnet'),
        platform: 'linux',
      }),
      { executable: '/usr/share/dotnet/dotnet' },
    );
    assert.deepEqual(
      resolveDotnet({
        workspaceFolders: [],
        configured: undefined,
        environment: { Path: 'C:\\Windows;C:\\Program Files\\dotnet' },
        isFile: files('C:\\Program Files\\dotnet\\dotnet.exe'),
        platform: 'win32',
      }),
      { executable: 'C:\\Program Files\\dotnet\\dotnet.exe' },
    );
  });

  it('never runs a dotnet that sits in the workspace folder, which Windows looks in first', () => {
    for (const platform of ['win32', 'linux'] as const) {
      const answer = resolveDotnet({
        workspaceFolders: [],
        configured: 'dotnet',
        environment: {
          PATH: ['.', '', 'tools', platform === 'win32' ? 'C:\\Elsewhere' : '/elsewhere'].join(
            platform === 'win32' ? ';' : ':',
          ),
        },
        isFile: files('dotnet.exe', 'dotnet', 'tools/dotnet', '.\\dotnet.exe', 'tools\\dotnet.exe'),
        platform,
      });

      assert.ok('reason' in answer, platform);
      assert.match(answer.reason, /PATH/u, platform);
    }
  });

  it('runs only a program Windows can start directly: dotnet.exe, not a script', () => {
    const answer = resolveDotnet({
      workspaceFolders: [],
      configured: 'dotnet',
      environment: { PATH: 'C:\\Tools' },
      isFile: files('C:\\Tools\\dotnet.cmd', 'C:\\Tools\\dotnet.bat'),
      platform: 'win32',
    });

    assert.ok('reason' in answer);
  });

  it('refuses a path that would be resolved inside the workspace, and says which setting to fix', () => {
    for (const [configured, platform] of [
      ['./.tools/dotnet', 'linux'],
      ['tools/dotnet', 'linux'],
      ['..\\dotnet.exe', 'win32'],
      ['~/dotnet/dotnet', 'linux'],
    ] as const) {
      const answer = resolveDotnet({ workspaceFolders: [], configured, environment: {}, platform });

      assert.ok('reason' in answer, configured);
      assert.match(answer.reason, /absolute path/u, configured);
      assert.ok(answer.reason.includes(DOTNET_PATH_SETTING), configured);
    }
  });

  it('refuses quotes, and on Windows what cmd.exe would act on', () => {
    for (const [configured, platform] of [
      ['"/usr/bin/dotnet"', 'linux'],
      ['/usr/bin/dotnet\nrm', 'linux'],
      ['C:\\100%\\dotnet.exe', 'win32'],
    ] as const) {
      const answer = resolveDotnet({ workspaceFolders: [], configured, environment: {}, platform });

      assert.ok('reason' in answer, configured);
    }
  });

  it('uses an absolute path as the user wrote it', () => {
    assert.deepEqual(
      resolveDotnet({
        workspaceFolders: [],
        configured: '/opt/dotnet/dotnet',
        environment: {},
        isFile: () => false,
        platform: 'linux',
      }),
      { executable: '/opt/dotnet/dotnet' },
    );
  });
});
