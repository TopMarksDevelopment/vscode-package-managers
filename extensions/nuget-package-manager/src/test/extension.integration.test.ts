import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import * as vscode from 'vscode';

import { MsbuildFileLoader } from '../extension/projects/projectContext';
import { discoverProjects } from '../extension/projects/projectService';
import { createWorkspaceFileSystem } from '../extension/projects/workspaceFileSystem';
import {
  addNugetSource,
  discoverNugetSources,
  removeNugetSource,
  samePath,
  setNugetSourceEnabled,
} from '../extension/sources/nugetSourceService';
import type { PackageFeed, PackageVersionMetadata } from '../extension/feeds/packageFeed';
import { PackageFeedService } from '../extension/feeds/packageFeedService';
import type { ProviderDependencies } from '../extension/view/packageManagerViewProvider';
import { PackageManagerViewProvider } from '../extension/view/packageManagerViewProvider';
import { STALE_PROJECT } from '../../../../src/family/extension/knownProjects';
import type { UserInteraction } from '../../../../src/family/extension/userInteraction';
import type { ExtensionToWebviewMessage } from '../shared/messages';
import type { PackageManagerState } from '../shared/model';

// One channel for the whole suite: VS Code creates channels asynchronously, and disposing one
// before creation finishes logs a leaked-disposable error.
const outputChannel = vscode.window.createOutputChannel(
  'Top Marks NuGet Package Manager Integration Tests',
);
// CI cannot show an output channel, so assertions that depend on `dotnet` quote what was logged.
const outputLines: string[] = [];
const testOutput: vscode.OutputChannel = {
  append: (value) => {
    outputLines.push(value);
    outputChannel.append(value);
  },
  appendLine: (value) => {
    outputLines.push(value);
    outputChannel.appendLine(value);
  },
  clear: () => outputChannel.clear(),
  dispose: () => outputChannel.dispose(),
  hide: () => outputChannel.hide(),
  name: outputChannel.name,
  replace: (value) => outputChannel.replace(value),
  show: outputChannel.show.bind(outputChannel),
};

interface FakeUi {
  readonly confirmations: string[];
  readonly errors: string[];
  readonly information: string[];
  readonly opened: string[];
  readonly ui: UserInteraction;
  readonly warnings: string[];
  confirmAnswer: boolean;
}

suite('Top Marks NuGet Package Manager extension', function () {
  this.timeout(60_000);

  let fixtureRoot: string;
  let temporaryRoot: string;
  let workspaceFolder: vscode.WorkspaceFolder;
  let appUri: vscode.Uri;
  let libraryUri: vscode.Uri;
  let centralPropsUri: vscode.Uri;

  suiteSetup(() => {
    const [openedFolder] = vscode.workspace.workspaceFolders ?? [];
    assert.ok(openedFolder, 'Expected the disposable fixture workspace to be open.');
    workspaceFolder = openedFolder;
    fixtureRoot = workspaceFolder.uri.fsPath;
    temporaryRoot = path.dirname(fixtureRoot);
    appUri = vscode.Uri.file(path.join(fixtureRoot, 'apps/Fixture.App/Fixture.App.csproj'));
    libraryUri = vscode.Uri.file(
      path.join(fixtureRoot, 'libraries/Fixture.Library/Fixture.Library.fsproj'),
    );
    centralPropsUri = vscode.Uri.file(path.join(fixtureRoot, 'Directory.Packages.props'));
  });

  suiteTeardown(() => {
    testOutput.dispose();
    // The folders are not removed here: `fixtureRoot` is VS Code's open workspace, which the suites
    // after this one still use, and on Windows a folder VS Code has open cannot be removed (the run
    // waits out 60 s). `.vscode-test.mjs` removes them once VS Code has closed.
  });

  test('loads its shared view container dependency', () => {
    assert.ok(vscode.extensions.getExtension('TopMarksDevelopment.top-marks-package-managers'));
  });

  test('registers its public commands', async () => {
    const extension = vscode.extensions.getExtension(
      'TopMarksDevelopment.top-marks-nuget-package-manager',
    );
    assert.ok(extension);
    await extension.activate();

    const commands = await vscode.commands.getCommands(true);
    assert.ok(commands.includes('topMarksNuGetPackageManager.addSource'));
    assert.ok(commands.includes('topMarksNuGetPackageManager.focus'));
    assert.ok(commands.includes('topMarksNuGetPackageManager.refresh'));
    assert.ok(commands.includes('topMarksNuGetPackageManager.openSettings'));
    assert.ok(commands.includes('topMarksNuGetPackageManager.showFilters'));
    assert.ok(commands.includes('topMarksNuGetPackageManager.hideFilters'));
  });

  test('serves every webview stylesheet, including the codicon font, from packaged files', async () => {
    const harness = createHarness();

    try {
      const html = harness.html();
      const stylesheets = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/gu)].map(
        (match) => match[1] ?? '',
      );

      const codicons = stylesheets.find((href) => href.endsWith('/media/codicons/codicon.css'));
      assert.ok(codicons);
      assert.match(html, /font-src integration-test;/u);

      for (const href of [...stylesheets, codicons.replace(/codicon\.css$/u, 'codicon.ttf')]) {
        await vscode.workspace.fs.stat(vscode.Uri.parse(href));
      }
    } finally {
      harness.dispose();
    }
  });

  test('discovers projects with opted-out, central and overridden package versions', async () => {
    const result = await discoverProjects();
    const centralFile = {
      displayPath: 'Directory.Packages.props',
      uri: centralPropsUri.toString(),
    };

    assert.deepEqual(result.warnings, []);
    assert.deepEqual(
      result.projects.filter((project) => project.uri.startsWith(workspaceFolder.uri.toString())),
      [
        {
          name: 'Fixture.App',
          packages: [
            { id: 'NUnit', version: '4.3.2', versionOrigin: 'project' },
            {
              condition: "'$(Configuration)' == 'Debug'",
              id: 'Serilog',
              version: '4.2.0',
              versionOrigin: 'project',
            },
          ],
          relativePath: 'apps/Fixture.App/Fixture.App.csproj',
          uri: appUri.toString(),
        },
        {
          centralPackagesFile: centralFile,
          name: 'Fixture.Library',
          packages: [
            { id: 'FSharp.Core', version: '8.0.403', versionOrigin: 'versionOverride' },
            {
              condition: "'$(TargetFramework)' == 'net8.0'",
              id: 'Microsoft.Extensions.Logging',
              version: '9.0.1',
              versionFile: centralFile,
              versionOrigin: 'central',
            },
          ],
          relativePath: 'libraries/Fixture.Library/Fixture.Library.fsproj',
          uri: libraryUri.toString(),
        },
      ],
    );
  });

  test('treats an unreadable MSBuild file above a project as absent, as MSBuild does', async () => {
    const locked = vscode.Uri.joinPath(
      workspaceFolder.uri,
      'libraries',
      'Directory.Packages.props',
    );
    const broken = vscode.Uri.joinPath(workspaceFolder.uri, 'apps', 'Directory.Build.props');
    const files: Pick<vscode.FileSystem, 'readFile'> = {
      readFile: (uri) =>
        uri.toString() === locked.toString()
          ? Promise.reject(vscode.FileSystemError.NoPermissions(uri))
          : uri.toString() === broken.toString()
            ? Promise.reject(vscode.FileSystemError.Unavailable(uri))
            : vscode.workspace.fs.readFile(uri),
    };
    const loader = new MsbuildFileLoader(createWorkspaceFileSystem(files));

    const context = await loader.loadProjectContext(libraryUri.toString());
    assert.deepEqual(
      context.centralPackageFiles.map((file) => file.location),
      [centralPropsUri.toString()],
    );

    // Any other failure is reported rather than silently changing which files apply.
    await assert.rejects(loader.loadProjectContext(appUri.toString()), { code: 'Unavailable' });
  });

  test('refreshes the view with projects, attributed sources and package lookups', async () => {
    const harness = createHarness();

    try {
      await harness.provider.refresh();
      const state = harness.lastState();
      // A source whose configuration file could not be listed is reported as unknown, and the
      // reason is only in the output channel.
      const outputChannel = `Output channel:\n${outputLines.join('\n')}`;

      assert.equal(state.status, 'ready');
      assert.equal(state.trusted, true);
      assert.equal(state.lookupInProgress, false);
      assert.deepEqual(state.warnings, [], outputChannel);
      assert.deepEqual(
        state.projects.map((project) => project.name),
        ['Fixture.App', 'Fixture.Library'],
      );
      assert.deepEqual(
        state.sources
          .filter((source) => source.workspaceFolderUri === workspaceFolder.uri.toString())
          .map((source) => [source.name, source.provenance, source.canRemove]),
        [
          ['Fixture workspace', 'workspace', true],
          ['Inherited parent', 'inherited', false],
        ],
        outputChannel,
      );
      const declaredIn = state.sources.find(
        (source) => source.name === 'Inherited parent',
      )?.declaredIn;
      assert.ok(declaredIn, outputChannel);
      assert.ok(samePath(declaredIn, path.join(temporaryRoot, 'NuGet.Config')));
      assert.deepEqual(
        state.packages.map((installedPackage) => [installedPackage.id, installedPackage.lookup]),
        [
          ['FSharp.Core', 'notFound'],
          ['Microsoft.Extensions.Logging', 'notFound'],
          ['NUnit', 'notFound'],
          ['Serilog', 'notFound'],
        ],
      );
    } finally {
      harness.dispose();
    }
  });

  test('searches local feeds and loads package details through webview messages', async () => {
    const harness = createHarness();

    try {
      await harness.provider.refresh();
      await harness.provider.receive({ query: 'fixture', requestId: 7, skip: 0, type: 'search' });
      await harness.provider.receive({
        id: 'fixture.tools',
        requestId: 8,
        type: 'loadPackageDetails',
      });

      const search = harness.lastMessage('searchResults');
      assert.equal(search.requestId, 7);
      assert.deepEqual(
        search.results.map((result) => [result.id, result.version, result.feedName]),
        [['Fixture.Tools', '1.1.0', 'Fixture workspace']],
      );

      const details = harness.lastMessage('packageDetails');
      assert.equal(details.requestId, 8);
      assert.equal(details.details?.id, 'Fixture.Tools');
      assert.equal(details.details?.selected?.version, '1.1.0');
      assert.equal(details.details?.selected?.license?.expression, 'MIT');
      assert.equal(details.details?.selected?.reportsAdvisories, false);
      assert.deepEqual(
        details.details?.versions.map((version) => version.version),
        ['2.0.0-beta.1', '1.1.0', '1.0.0'],
      );
    } finally {
      harness.dispose();
    }
  });

  test('resolves search-result owners when the broad feed search reports only authors', async () => {
    let ownershipLookups = 0;
    const feed: PackageFeed = {
      getOwnership: () => {
        ownershipLookups += 1;
        return Promise.resolve({ owners: 'tonerdo', verified: true });
      },
      getVersions: () => Promise.resolve(undefined),
      key: 'coverlet',
      kind: 'remote',
      name: 'nuget.org',
      reportsAdvisories: true,
      search: () =>
        Promise.resolve({
          results: [
            {
              authors: 'Toni Solarin-Sodara, Microsoft',
              id: 'coverlet.collector',
              version: '10.1.0',
            },
          ],
          totalHits: 1,
        }),
    };
    const feeds = new PackageFeedService((key) => ({ ...feed, key }));
    const harness = createHarness({
      discoverProjects: () => Promise.resolve({ projects: [], warnings: [] }),
      discoverSources: () =>
        Promise.resolve({
          sources: [
            {
              canRemove: false,
              canToggle: false,
              enabled: true,
              location: 'https://api.nuget.org/v3/index.json',
              name: 'nuget.org',
              provenance: 'inherited',
              workspaceFolder: workspaceFolder.name,
              workspaceFolderUri: workspaceFolder.uri.toString(),
            },
          ],
          warnings: [],
        }),
      feeds,
    });

    try {
      await harness.provider.whenLoaded();
      await harness.provider.receive({ query: 'coverlet', requestId: 9, skip: 0, type: 'search' });

      assert.equal(ownershipLookups, 1);
      assert.deepEqual(harness.lastMessage('searchResults').results[0]?.publisher, {
        name: 'tonerdo',
        ownersFrom: 'nuget.org',
        verified: true,
      });
    } finally {
      harness.dispose();
    }
  });

  test('installs, updates and uninstalls a package without disturbing the project file', async () => {
    const harness = createHarness();
    const original = await readFile(appUri.fsPath, 'utf8');

    try {
      await harness.provider.refresh();
      await harness.provider.receive({
        id: 'Fixture.Tools',
        projectUris: [appUri.toString()],
        type: 'installPackage',
        version: '1.0.0',
      });

      assert.deepEqual(harness.fakeUi.errors, []);
      assert.equal(
        await readFile(appUri.fsPath, 'utf8'),
        original.replace(
          '    <PackageReference Include="NUnit" Version="4.3.2" />',
          '    <PackageReference Include="Fixture.Tools" Version="1.0.0" />\n    <PackageReference Include="NUnit" Version="4.3.2" />',
        ),
      );

      const installed = harness
        .lastState()
        .packages.find((installedPackage) => installedPackage.id === 'Fixture.Tools');
      assert.equal(installed?.updateVersion, '1.1.0');

      await harness.provider.receive({
        ids: ['Fixture.Tools'],
        projectUris: [appUri.toString()],
        type: 'updatePackages',
      });
      assert.match(
        await readFile(appUri.fsPath, 'utf8'),
        /Include="Fixture\.Tools" Version="1\.1\.0"/u,
      );

      await harness.provider.receive({
        id: 'Fixture.Tools',
        projectUris: [appUri.toString()],
        type: 'uninstallPackage',
      });
      assert.equal(harness.fakeUi.confirmations.length, 1);
      assert.equal(await readFile(appUri.fsPath, 'utf8'), original);
    } finally {
      harness.dispose();
    }
  });

  test('updates only the project it is sent for', async () => {
    const harness = createHarness();
    const originals = await Promise.all(
      [appUri, libraryUri, centralPropsUri].map(
        async (uri) => [uri.fsPath, await readFile(uri.fsPath, 'utf8')] as const,
      ),
    );

    try {
      await harness.provider.refresh();
      await harness.provider.receive({
        id: 'Fixture.Tools',
        projectUris: [appUri.toString(), libraryUri.toString()],
        type: 'installPackage',
        version: '1.0.0',
      });
      assert.deepEqual(harness.fakeUi.errors, []);
      assert.deepEqual(
        harness
          .lastState()
          .packages.find((installedPackage) => installedPackage.id === 'Fixture.Tools')
          ?.installs.map((install) => install.updateVersion),
        ['1.1.0', '1.1.0'],
        'Both projects are offered the update, so only the message can keep it from App.',
      );

      // Library takes its version from Directory.Packages.props; App declares its own.
      await harness.provider.receive({
        ids: ['Fixture.Tools'],
        projectUris: [libraryUri.toString()],
        type: 'updatePackages',
      });

      assert.deepEqual(harness.fakeUi.errors, []);
      assert.match(
        await readFile(centralPropsUri.fsPath, 'utf8'),
        /<PackageVersion Include="Fixture\.Tools" Version="1\.1\.0" \/>/u,
      );
      assert.match(
        await readFile(appUri.fsPath, 'utf8'),
        /Include="Fixture\.Tools" Version="1\.0\.0"/u,
      );
    } finally {
      harness.dispose();
      for (const [location, text] of originals) {
        await writeFile(location, text);
      }
    }
  });

  test('leaves a held package alone, and updates it once released', async () => {
    const harness = createHarness();
    const original = await readFile(appUri.fsPath, 'utf8');

    try {
      await harness.provider.refresh();
      await harness.provider.receive({
        id: 'Fixture.Tools',
        projectUris: [appUri.toString()],
        type: 'installPackage',
        version: '1.0.0',
      });
      assert.equal(
        harness
          .lastState()
          .packages.find((installedPackage) => installedPackage.id === 'Fixture.Tools')
          ?.updateVersion,
        '1.1.0',
        'An update is offered, so only the hold can keep it from being made.',
      );
      await harness.provider.receive({
        held: true,
        id: 'fixture.tools',
        projectUris: [appUri.toString()],
        type: 'setHold',
      });
      assert.equal(
        harness
          .lastState()
          .packages.find((installedPackage) => installedPackage.id === 'Fixture.Tools')?.installs[0]
          ?.held,
        'here',
      );

      await harness.provider.receive({
        ids: ['Fixture.Tools'],
        projectUris: [appUri.toString()],
        type: 'updatePackages',
      });
      assert.match(
        await readFile(appUri.fsPath, 'utf8'),
        /Include="Fixture\.Tools" Version="1\.0\.0"/u,
      );

      // From a Consolidate or Updates row's details, the install is that row's change: held.
      await harness.provider.receive({
        id: 'Fixture.Tools',
        origin: 'consolidate',
        projectUris: [appUri.toString()],
        type: 'installPackage',
        version: '1.1.0',
      });
      assert.match(
        await readFile(appUri.fsPath, 'utf8'),
        /Include="Fixture\.Tools" Version="1\.0\.0"/u,
      );
      assert.match(harness.fakeUi.information.at(-1) ?? '', /is held in the chosen projects/u);

      // A version chosen anywhere else is an explicit choice, which a hold does not stop.
      await harness.provider.receive({
        id: 'Fixture.Tools',
        projectUris: [appUri.toString()],
        type: 'installPackage',
        version: '1.1.0',
      });
      assert.match(
        await readFile(appUri.fsPath, 'utf8'),
        /Include="Fixture\.Tools" Version="1\.1\.0"/u,
      );
      await harness.provider.receive({
        id: 'Fixture.Tools',
        projectUris: [appUri.toString()],
        type: 'installPackage',
        version: '1.0.0',
      });

      await harness.provider.receive({
        held: false,
        id: 'Fixture.Tools',
        projectUris: [appUri.toString()],
        type: 'setHold',
      });
      await harness.provider.receive({
        ids: ['Fixture.Tools'],
        projectUris: [appUri.toString()],
        type: 'updatePackages',
      });
      assert.match(
        await readFile(appUri.fsPath, 'utf8'),
        /Include="Fixture\.Tools" Version="1\.1\.0"/u,
      );
      assert.deepEqual(harness.fakeUi.errors, []);
    } finally {
      harness.dispose();
      await writeFile(appUri.fsPath, original);
    }
  });

  test('asks before one update that writes to several projects, and writes nothing when cancelled', async () => {
    const harness = createHarness();
    const originals = await Promise.all(
      [appUri, libraryUri, centralPropsUri].map(
        async (uri) => [uri.fsPath, await readFile(uri.fsPath, 'utf8')] as const,
      ),
    );

    try {
      await harness.provider.refresh();
      await harness.provider.receive({
        id: 'Fixture.Tools',
        projectUris: [appUri.toString(), libraryUri.toString()],
        type: 'installPackage',
        version: '1.0.0',
      });
      assert.deepEqual(harness.fakeUi.errors, []);
      assert.equal(harness.fakeUi.confirmations.length, 1, 'an install into two projects asks');
      const installed = await Promise.all(
        [appUri, libraryUri, centralPropsUri].map((uri) => readFile(uri.fsPath, 'utf8')),
      );

      // One package to one version is a single operation, yet it writes App and the props file.
      harness.fakeUi.confirmAnswer = false;
      await harness.provider.receive({
        ids: ['Fixture.Tools'],
        projectUris: [appUri.toString(), libraryUri.toString()],
        type: 'updatePackages',
      });

      assert.deepEqual(harness.fakeUi.errors, []);
      assert.equal(harness.fakeUi.confirmations.length, 2);
      assert.match(harness.fakeUi.confirmations[1] ?? '', /App\.csproj/u);
      assert.match(harness.fakeUi.confirmations[1] ?? '', /Directory\.Packages\.props/u);
      assert.deepEqual(
        await Promise.all(
          [appUri, libraryUri, centralPropsUri].map((uri) => readFile(uri.fsPath, 'utf8')),
        ),
        installed,
      );
    } finally {
      harness.dispose();
      for (const [location, text] of originals) {
        await writeFile(location, text);
      }
    }
  });

  test('changes nothing, and says so, when one of the projects is not known', async () => {
    const harness = createHarness();
    const original = await readFile(appUri.fsPath, 'utf8');

    try {
      await harness.provider.refresh();
      await harness.provider.receive({
        id: 'Fixture.Tools',
        projectUris: [appUri.toString()],
        type: 'installPackage',
        version: '1.0.0',
      });
      const installed = await readFile(appUri.fsPath, 'utf8');

      await harness.provider.receive({
        ids: ['Fixture.Tools'],
        projectUris: [
          appUri.toString(),
          vscode.Uri.file(path.join(path.dirname(appUri.fsPath), 'Gone.csproj')).toString(),
        ],
        type: 'updatePackages',
      });

      assert.deepEqual(harness.fakeUi.errors, [STALE_PROJECT]);
      assert.equal(await readFile(appUri.fsPath, 'utf8'), installed);
    } finally {
      harness.dispose();
      await writeFile(appUri.fsPath, original);
    }
  });

  test('installs into a centrally managed project through Directory.Packages.props', async () => {
    const harness = createHarness();
    const originalProject = await readFile(libraryUri.fsPath, 'utf8');
    const originalProps = await readFile(centralPropsUri.fsPath, 'utf8');

    try {
      await harness.provider.refresh();
      await harness.provider.receive({
        id: 'Fixture.Tools',
        projectUris: [libraryUri.toString()],
        type: 'installPackage',
        version: '1.1.0',
      });

      assert.deepEqual(harness.fakeUi.errors, []);
      assert.match(
        await readFile(libraryUri.fsPath, 'utf8'),
        /<PackageReference Include="Fixture\.Tools" \/>/u,
      );
      assert.match(
        await readFile(centralPropsUri.fsPath, 'utf8'),
        /<PackageVersion Include="Fixture\.Tools" Version="1\.1\.0" \/>/u,
      );

      await harness.provider.receive({
        id: 'Fixture.Tools',
        projectUris: [libraryUri.toString()],
        type: 'uninstallPackage',
      });
      assert.equal(await readFile(libraryUri.fsPath, 'utf8'), originalProject);
    } finally {
      await vscode.workspace.fs.writeFile(centralPropsUri, new TextEncoder().encode(originalProps));
      harness.dispose();
    }
  });

  test('refuses to overwrite a project with unsaved editor changes', async () => {
    const harness = createHarness();
    const original = await readFile(appUri.fsPath, 'utf8');
    const document = await vscode.workspace.openTextDocument(appUri);

    try {
      await harness.provider.refresh();
      const edit = new vscode.WorkspaceEdit();
      edit.insert(appUri, new vscode.Position(0, 0), '<!-- unsaved -->\n');
      assert.ok(await vscode.workspace.applyEdit(edit));
      assert.ok(document.isDirty);

      await harness.provider.receive({
        id: 'Fixture.Tools',
        projectUris: [appUri.toString()],
        type: 'installPackage',
        version: '1.0.0',
      });

      assert.match(harness.fakeUi.errors[0] ?? '', /unsaved changes/u);
      assert.equal(await readFile(appUri.fsPath, 'utf8'), original);
    } finally {
      await vscode.commands.executeCommand('workbench.action.files.revert', appUri);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      harness.dispose();
    }
  });

  test('rejects webview requests for unknown projects and files', async () => {
    const harness = createHarness();

    try {
      await harness.provider.refresh();
      await harness.provider.receive({
        id: 'Fixture.Tools',
        projectUris: [vscode.Uri.file(path.join(temporaryRoot, 'Elsewhere.csproj')).toString()],
        type: 'installPackage',
        version: '1.0.0',
      });
      await harness.provider.receive({
        type: 'openFile',
        uri: vscode.Uri.file(path.join(temporaryRoot, 'NuGet.Config')).toString(),
      });
      await harness.provider.receive({ type: 'deleteEverything' });

      assert.match(harness.fakeUi.errors[0] ?? '', /no longer in the workspace/u);
      assert.deepEqual(harness.fakeUi.opened, []);

      await harness.provider.receive({ type: 'openFile', uri: centralPropsUri.toString() });
      assert.deepEqual(harness.fakeUi.opened, [centralPropsUri.toString()]);
    } finally {
      harness.dispose();
    }
  });

  test('routes source actions by provenance and leaves inherited configuration untouched', async () => {
    const harness = createHarness();
    const parentConfigPath = path.join(temporaryRoot, 'NuGet.Config');
    const parentBefore = await readFile(parentConfigPath, 'utf8');

    try {
      await harness.provider.refresh();
      await harness.provider.receive({
        enabled: false,
        name: 'Inherited parent',
        type: 'setSourceEnabled',
        workspaceFolderUri: workspaceFolder.uri.toString(),
      });
      await harness.provider.receive({
        name: 'Inherited parent',
        type: 'removeSource',
        workspaceFolderUri: workspaceFolder.uri.toString(),
      });

      assert.deepEqual(harness.fakeUi.warnings.length, 2);
      assert.match(harness.fakeUi.warnings[0] ?? '', /Declared in .*NuGet\.Config/iu);
      assert.equal(await readFile(parentConfigPath, 'utf8'), parentBefore);

      await harness.provider.receive({
        enabled: false,
        name: 'Fixture workspace',
        type: 'setSourceEnabled',
        workspaceFolderUri: workspaceFolder.uri.toString(),
      });
      assert.equal(
        harness.lastState().sources.find((source) => source.name === 'Fixture workspace')?.enabled,
        false,
      );

      await harness.provider.receive({
        enabled: true,
        name: 'Fixture workspace',
        type: 'setSourceEnabled',
        workspaceFolderUri: workspaceFolder.uri.toString(),
      });
      assert.equal(
        harness.lastState().sources.find((source) => source.name === 'Fixture workspace')?.enabled,
        true,
      );

      await harness.provider.receive({
        name: 'Inherited parent',
        type: 'openSourceConfig',
        workspaceFolderUri: workspaceFolder.uri.toString(),
      });
      const opened = harness.fakeUi.opened[0];
      assert.ok(opened);
      assert.ok(samePath(vscode.Uri.parse(opened).fsPath, parentConfigPath));
    } finally {
      harness.dispose();
    }
  });

  test('uses real dotnet operations without mutating inherited source configuration', async () => {
    const addedSourceName = 'Added by integration test';
    const addedSourcePath = path.join(fixtureRoot, 'local-packages');
    await mkdir(addedSourcePath);

    await addNugetSource(workspaceFolder, addedSourceName, addedSourcePath);
    await setNugetSourceEnabled(workspaceFolder, addedSourceName, false);
    assert.equal(await sourceEnabled(addedSourceName), false);

    await setNugetSourceEnabled(workspaceFolder, addedSourceName, true);
    assert.equal(await sourceEnabled(addedSourceName), true);

    await removeNugetSource(workspaceFolder, addedSourceName);
    assert.equal(await sourceEnabled(addedSourceName), undefined);

    const parentConfigPath = path.join(temporaryRoot, 'NuGet.Config');
    const workspaceConfigPath = path.join(fixtureRoot, 'NuGet.Config');
    const configsBefore = await Promise.all([
      readFile(parentConfigPath, 'utf8'),
      readFile(workspaceConfigPath, 'utf8'),
    ]);

    await assert.rejects(setNugetSourceEnabled(workspaceFolder, 'Inherited parent', false));
    await assert.rejects(removeNugetSource(workspaceFolder, 'Inherited parent'));

    assert.deepEqual(
      await Promise.all([
        readFile(parentConfigPath, 'utf8'),
        readFile(workspaceConfigPath, 'utf8'),
      ]),
      configsBefore,
    );
    assert.equal(await sourceEnabled('Inherited parent'), true);
  });

  test('settles lookup progress when a newer refresh supersedes slow package lookups', async () => {
    let includeProjects = true;
    let lookupStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      lookupStarted = resolve;
    });
    const slowFeed: PackageFeed = {
      getVersions: (_id, _options, signal) => {
        lookupStarted();
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
          );
        });
      },
      key: 'slow',
      kind: 'remote',
      name: 'Slow feed',
      reportsAdvisories: true,
      search: () => Promise.resolve({ results: [] }),
    };
    const harness = createHarness({
      discoverProjects: () =>
        Promise.resolve({
          projects: includeProjects
            ? [
                {
                  name: 'Slow',
                  packages: [{ id: 'Slow.Package', version: '1.0.0', versionOrigin: 'project' }],
                  relativePath: 'Slow.csproj',
                  uri: appUri.toString(),
                },
              ]
            : [],
          warnings: [],
        }),
      discoverSources: () =>
        Promise.resolve({
          sources: [
            {
              canRemove: false,
              canToggle: false,
              enabled: true,
              location: 'https://slow.example.test/v3/index.json',
              name: 'Slow feed',
              provenance: 'unknown',
              workspaceFolder: workspaceFolder.name,
              workspaceFolderUri: workspaceFolder.uri.toString(),
            },
          ],
          warnings: [],
        }),
      feeds: new PackageFeedService(() => slowFeed),
    });

    try {
      const first = harness.provider.refresh();
      await started;
      assert.equal(harness.lastState().lookupInProgress, true);

      includeProjects = false;
      await harness.provider.refresh();
      await first;

      assert.equal(harness.lastState().lookupInProgress, false);
      assert.deepEqual(harness.lastState().packages, []);
    } finally {
      harness.dispose();
    }
  });

  test('loads only on request, then reports updates and opens the Updates tab', async () => {
    let discoveries = 0;
    const feed: PackageFeed = {
      getVersions: () =>
        Promise.resolve([
          { listed: true, version: '1.0.0' },
          { listed: true, version: '2.0.0' },
        ]),
      key: 'contoso',
      kind: 'remote',
      name: 'Contoso',
      reportsAdvisories: true,
      search: () => Promise.resolve({ results: [] }),
    };
    const dependencies: Partial<ProviderDependencies> = {
      discoverProjects: () => {
        discoveries += 1;
        return Promise.resolve({
          projects: [
            {
              name: 'App',
              packages: [{ id: 'Contoso.Sdk', version: '1.0.0', versionOrigin: 'project' }],
              relativePath: 'App.csproj',
              uri: appUri.toString(),
            },
          ],
          warnings: [],
        });
      },
      discoverSources: () =>
        Promise.resolve({
          sources: [
            {
              canRemove: false,
              canToggle: false,
              enabled: true,
              location: 'https://contoso.example.test/v3/index.json',
              name: 'Contoso',
              provenance: 'unknown',
              workspaceFolder: workspaceFolder.name,
              workspaceFolderUri: workspaceFolder.uri.toString(),
            },
          ],
          warnings: [],
        }),
      feeds: new PackageFeedService(() => feed),
      ui: createFakeUi().ui,
    };
    const extension = vscode.extensions.getExtension(
      'TopMarksDevelopment.top-marks-nuget-package-manager',
    );
    assert.ok(extension);
    const subscriptions: vscode.Disposable[] = [];
    const idle = new PackageManagerViewProvider(
      extension.extensionUri,
      testOutput,
      subscriptions,
      dependencies,
    );

    try {
      await idle.refreshIfLoaded('projects');
      assert.equal(discoveries, 0);

      await idle.whenLoaded();
      assert.deepEqual(idle.availableUpdates(), [{ id: 'Contoso.Sdk', version: '2.0.0' }]);

      const messages: ExtensionToWebviewMessage[] = [];
      idle.resolveWebviewView(createWebviewView(messages));
      await idle.showTab('updates');
      assert.equal(
        messages.some((message) => message.type === 'showTab'),
        false,
      );

      await idle.receive({ type: 'ready' });
      assert.equal(messages.find((message) => message.type === 'state')?.state.status, 'ready');
      assert.deepEqual(
        messages.find((message) => message.type === 'showTab'),
        { tab: 'updates', type: 'showTab' },
      );
      assert.equal(discoveries, 1, 'Opening the view after a background load reuses its results.');
    } finally {
      idle.dispose();
      subscriptions.forEach((subscription) => subscription.dispose());
    }
  });

  test('reports vulnerable packages, and the packages whose feed cannot be checked', async () => {
    const metadata = (id: string, vulnerabilities: PackageVersionMetadata['vulnerabilities']) => ({
      dependencyGroups: [],
      id,
      requireLicenseAcceptance: false,
      tags: [],
      version: '1.0.0',
      vulnerabilities,
    });
    const remote: PackageFeed = {
      getVersions: (id) =>
        Promise.resolve(
          id === 'Contoso.Sdk'
            ? [
                {
                  listed: true,
                  metadata: metadata(id, [
                    { advisoryUrl: 'https://github.com/advisories/GHSA-1', severity: 'critical' },
                  ]),
                  version: '1.0.0',
                },
              ]
            : undefined,
        ),
      key: 'contoso',
      kind: 'remote',
      name: 'Contoso',
      reportsAdvisories: true,
      search: () => Promise.resolve({ results: [] }),
    };
    const local: PackageFeed = {
      getVersions: (id) =>
        Promise.resolve(
          id === 'Internal.Lib'
            ? [{ listed: true, metadata: metadata(id, []), version: '1.0.0' }]
            : undefined,
        ),
      key: 'local',
      kind: 'local',
      name: 'Local drop',
      reportsAdvisories: false,
      search: () => Promise.resolve({ results: [] }),
    };
    const source = (name: string, location: string) => ({
      canRemove: false,
      canToggle: false,
      enabled: true,
      location,
      name,
      provenance: 'unknown' as const,
      workspaceFolder: workspaceFolder.name,
      workspaceFolderUri: workspaceFolder.uri.toString(),
    });
    const harness = createHarness({
      discoverProjects: () =>
        Promise.resolve({
          projects: [
            {
              name: 'App',
              packages: [
                { id: 'Contoso.Sdk', version: '1.0.0', versionOrigin: 'project' },
                { id: 'Internal.Lib', version: '1.0.0', versionOrigin: 'project' },
              ],
              relativePath: 'App.csproj',
              uri: appUri.toString(),
            },
          ],
          warnings: [],
        }),
      discoverSources: () =>
        Promise.resolve({
          sources: [
            source('Contoso', 'https://contoso.example.test/v3/index.json'),
            source('Local drop', path.join(fixtureRoot, 'local-drop')),
          ],
          warnings: [],
        }),
      feeds: new PackageFeedService((_key, candidate) =>
        candidate.name === 'Contoso' ? remote : local,
      ),
    });

    try {
      await harness.provider.whenLoaded();

      assert.deepEqual(harness.provider.securityFindings(), {
        unchecked: [{ feedName: 'Local drop', id: 'Internal.Lib' }],
        vulnerable: [{ advisories: 1, id: 'Contoso.Sdk', severity: 'critical', version: '1.0.0' }],
      });
    } finally {
      harness.dispose();
    }
  });

  test('does not create a config while rejecting inherited source changes', async () => {
    const nestedRoot = path.join(fixtureRoot, 'without-root-config');
    const nestedConfigPath = path.join(nestedRoot, 'NuGet.Config');
    await mkdir(nestedRoot);
    const nestedFolder = {
      index: 1,
      name: 'without-root-config',
      uri: vscode.Uri.file(nestedRoot),
    } satisfies vscode.WorkspaceFolder;

    await assert.rejects(
      setNugetSourceEnabled(nestedFolder, 'Inherited parent', false),
      /not declared in the workspace NuGet\.Config/u,
    );
    await assert.rejects(
      removeNugetSource(nestedFolder, 'Inherited parent'),
      /not declared in the workspace NuGet\.Config/u,
    );
    await assert.rejects(readFile(nestedConfigPath, 'utf8'), /ENOENT/u);
  });

  async function sourceEnabled(name: string): Promise<boolean | undefined> {
    const result = await discoverNugetSources(testOutput);
    return result.sources.find(
      (source) =>
        source.workspaceFolderUri === workspaceFolder.uri.toString() && source.name === name,
    )?.enabled;
  }
});

function createHarness(dependencies: Partial<ProviderDependencies> = {}): {
  dispose(): void;
  fakeUi: FakeUi;
  lastMessage<Type extends ExtensionToWebviewMessage['type']>(
    type: Type,
  ): Extract<ExtensionToWebviewMessage, { type: Type }>;
  html(): string;
  lastState(): PackageManagerState;
  provider: PackageManagerViewProvider;
} {
  const extension = vscode.extensions.getExtension(
    'TopMarksDevelopment.top-marks-nuget-package-manager',
  );
  assert.ok(extension);
  const subscriptions: vscode.Disposable[] = [];
  const messages: ExtensionToWebviewMessage[] = [];
  const fakeUi = createFakeUi();
  const provider = new PackageManagerViewProvider(
    extension.extensionUri,
    testOutput,
    subscriptions,
    {
      ui: fakeUi.ui,
      ...dependencies,
    },
  );
  const view = createWebviewView(messages);
  provider.resolveWebviewView(view);

  return {
    dispose: () => {
      provider.dispose();
      subscriptions.forEach((subscription) => subscription.dispose());
    },
    fakeUi,
    lastMessage: (type) => {
      const message = [...messages].reverse().find((candidate) => candidate.type === type);
      assert.ok(message, `Expected a ${type} message`);
      return message as Extract<ExtensionToWebviewMessage, { type: typeof type }>;
    },
    html: () => view.webview.html,
    lastState: () => {
      const message = [...messages].reverse().find((candidate) => candidate.type === 'state');
      assert.ok(message?.type === 'state');
      return message.state;
    },
    provider,
  };
}

function createFakeUi(): FakeUi {
  const fake: FakeUi = {
    confirmAnswer: true,
    confirmations: [],
    errors: [],
    information: [],
    opened: [],
    ui: {
      confirm: (message, detail) => {
        fake.confirmations.push(`${message}\n${detail ?? ''}`);
        return Promise.resolve(fake.confirmAnswer);
      },
      openFile: (uri) => {
        fake.opened.push(uri.toString());
        return Promise.resolve();
      },
      showError: (message) => fake.errors.push(message),
      pickMany: () => Promise.resolve(undefined),
      showInformation: (message) => fake.information.push(message),
      showWarning: (message) => fake.warnings.push(message),
      withProgress: (_title, task) => task(() => false),
    },
    warnings: [],
  };

  return fake;
}

function createWebviewView(messages: ExtensionToWebviewMessage[]): vscode.WebviewView {
  const webview = {
    asWebviewUri: (uri: vscode.Uri) => uri,
    cspSource: 'integration-test',
    html: '',
    onDidReceiveMessage: () => new vscode.Disposable(() => undefined),
    options: {},
    postMessage: (message: ExtensionToWebviewMessage) => {
      messages.push(message);
      return Promise.resolve(true);
    },
  };

  return {
    onDidDispose: () => new vscode.Disposable(() => undefined),
    webview,
  } as unknown as vscode.WebviewView;
}
