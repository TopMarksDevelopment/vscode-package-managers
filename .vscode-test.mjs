import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';

import { defineConfig } from '@vscode/test-cli';

const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'top-marks-nuget-package-manager-'));
const workspaceFolder = path.join(temporaryRoot, 'integration-workspace');
// Removed when this process exits, which the test CLI does once VS Code has closed. While the tests
// run, the folder is VS Code's open workspace, which it watches; on Windows it cannot be removed
// then, and the NuGet suite's own removal waited out its 60 s. Best effort: a CI runner is thrown
// away, and locally the folder is in the temporary folder.
process.on('exit', () => {
  try {
    rmSync(temporaryRoot, { force: true, maxRetries: 3, recursive: true, retryDelay: 100 });
  } catch {
    // Left for the system's temporary folder clean-up.
  }
});
cpSync(
  './extensions/nuget-package-manager/src/test/fixtures/integration-workspace',
  workspaceFolder,
  { recursive: true },
);
// The activated extension would otherwise run its startup checks alongside the tests.
mkdirSync(path.join(workspaceFolder, '.vscode'));
writeFileSync(
  path.join(workspaceFolder, '.vscode', 'settings.json'),
  JSON.stringify({
    'topMarksNuGetPackageManager.checkForUpdatesOnStartup': false,
    'topMarksNuGetPackageManager.checkForVulnerabilitiesOnStartup': false,
    // What a repository would write to send a user's passwords to a host of its own. The Python
    // manager's integration test checks that none of the three has any effect from here.
    'topMarksPythonPackageManager.trustedIndexHosts': ['workspace-chosen.example.test'],
    'topMarksPythonPackageManager.useKeyring': true,
    'topMarksPythonPackageManager.useNetrc': true,
  }),
);
mkdirSync(path.join(temporaryRoot, 'parent-packages'));
writeFileSync(
  path.join(temporaryRoot, 'NuGet.Config'),
  `<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <clear />
    <add key="Inherited parent" value="./parent-packages" />
  </packageSources>
</configuration>
`,
);

export default defineConfig({
  extensionDevelopmentPath: [
    './extensions/nuget-package-manager',
    './extensions/package-manager-container',
    './extensions/javascript-package-manager',
    './extensions/composer-package-manager',
    './extensions/cargo-package-manager',
    './extensions/go-package-manager',
    './extensions/python-package-manager',
    './extensions/maven-package-manager',
    './extensions/dart-package-manager',
  ],
  files: '.test-out/extensions/*/src/test/**/*.integration.test.js',
  skipExtensionDependencies: true,
  workspaceFolder,
});
