import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import * as vscode from 'vscode';

import type { HttpClient } from '../../../../src/family/extension/http';
import type { UserInteraction } from '../../../../src/family/extension/userInteraction';
import { CentralSearch } from '../extension/centralSearch';
import { Osv } from '../extension/osv';
import { RepositoryMetadata } from '../extension/repositoryMetadata';
import { RepositoryFiles, RepositoryPoms } from '../extension/repositoryPoms';
import { readUserSettings } from '../extension/userSettings';
import { PackageManagerViewProvider } from '../extension/viewProvider';
import type { ExtensionToWebviewMessage } from '../shared/messages';
import type { PackageManagerState } from '../shared/model';

const EXTENSION_ID = 'TopMarksDevelopment.top-marks-maven-package-manager';
const VIEW_ID = 'topMarksMavenPackageManager.packages';

suite('Top Marks Maven Package Manager extension', function () {
  this.timeout(60_000);

  test('activates and registers its commands', async () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension, 'The extension should be loaded.');
    await extension.activate();

    const commands = await vscode.commands.getCommands(true);

    for (const command of ['focus', 'refresh', 'showFilters', 'hideFilters']) {
      assert.ok(
        commands.includes(`topMarksMavenPackageManager.${command}`),
        `${command} should be registered.`,
      );
    }
  });

  test('contributes a webview to the shared container, and no setting in this version', () => {
    const contributes = vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON as {
      contributes: {
        configuration?: unknown;
        views: Record<string, { id: string; type: string }[]>;
      };
    };
    const container = contributes.contributes.views.topMarksPackageManagers ?? [];

    assert.deepEqual(
      container.map((view) => [view.id, view.type]),
      [[VIEW_ID, 'webview']],
    );
    assert.equal(contributes.contributes.configuration, undefined);
    assert.ok(vscode.extensions.getExtension('TopMarksDevelopment.top-marks-package-managers'));
  });

  test('focuses its view and refreshes without error', async () => {
    await vscode.commands.executeCommand('topMarksMavenPackageManager.focus');
    await vscode.commands.executeCommand('topMarksMavenPackageManager.refresh');
  });

  /**
   * A change, end to end through the real view provider: the user's settings name a mirror of
   * Central with a credential, the provider asks it for the versions (and sends the credential
   * only there), the webview asks for Update, the provider plans and writes the `pom.xml` with the
   * manager's own editor and reads the workspace again. The network is a fake that answers only
   * the mirror; nothing is run.
   */
  test('updates a pom.xml through the view provider, asking the mirror the user’s settings name', async () => {
    const [folder] = vscode.workspace.workspaceFolders ?? [];
    assert.ok(folder, 'Expected the fixture workspace to be open.');
    const projectFolder = path.join(folder.uri.fsPath, 'maven-integration');
    const pomPath = path.join(projectFolder, 'pom.xml');
    const settingsPath = path.join('/home/integration', '.m2', 'settings.xml');
    const password = 'PLANTED-integration-S3CR3T';
    const requests: { readonly authorization?: string; readonly url: string }[] = [];
    const http: HttpClient = (url, options) => {
      const authorization = options?.headers?.authorization;
      requests.push({ url, ...(authorization ? { authorization } : {}) });
      const body = url.endsWith('/org/example/integration/lib/maven-metadata.xml')
        ? '<metadata><groupId>org.example.integration</groupId><artifactId>lib</artifactId><versioning><versions><version>1.0</version><version>2.0</version></versions></versioning></metadata>'
        : undefined;

      return Promise.resolve({
        json: () => Promise.reject(new Error('not JSON')),
        status: body === undefined || !url.startsWith('https://nexus.example.test/') ? 404 : 200,
        text: () => Promise.resolve(body ?? ''),
      });
    };
    const ui = fakeUi();
    const stored = new Map<string, unknown>();
    const messages: ExtensionToWebviewMessage[] = [];
    const subscriptions: vscode.Disposable[] = [];
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension);
    const repositories = new RepositoryFiles(http);
    const provider = new PackageManagerViewProvider(
      extension.extensionUri,
      vscode.window.createOutputChannel('Maven integration test'),
      subscriptions,
      {
        central: new RepositoryPoms(repositories),
        metadata: new RepositoryMetadata(repositories),
        osv: new Osv(http),
        search: new CentralSearch(http),
        settings: (trusted) =>
          readUserSettings({
            env: {},
            home: '/home/integration',
            readFile: (location) =>
              Promise.resolve(
                location === settingsPath
                  ? `<settings><mirrors><mirror><id>corp</id><mirrorOf>*</mirrorOf><url>https://nexus.example.test/maven/</url></mirror></mirrors><servers><server><id>corp</id><username>deploy</username><password>${password}</password></server></servers></settings>`
                  : undefined,
              ),
            trusted,
          }),
        // Kept in memory, so a hold set through the view is there for the next change.
        state: {
          get: <T>(key: string, fallback?: T) =>
            stored.has(key) ? (stored.get(key) as T) : fallback,
          update: (key: string, value: unknown) => {
            stored.set(key, value);
            return Promise.resolve();
          },
        } as Pick<vscode.Memento, 'get' | 'update'>,
        ui: ui.ui,
      },
    );
    const lastState = (): PackageManagerState => {
      const message = [...messages].reverse().find((candidate) => candidate.type === 'state');
      assert.ok(message?.type === 'state');
      return message.state;
    };
    /** The state once the lookup of `lib` has an answer at the version wanted. */
    const settled = async (version: string): Promise<PackageManagerState> => {
      for (let attempt = 0; attempt < 200; attempt++) {
        await provider.whenLoaded();
        const state = lastState();
        const lib = state.packages.find((entry) => entry.id === 'org.example.integration:lib');

        if (
          state.status === 'ready' &&
          !state.lookupInProgress &&
          lib?.installs[0]?.version === version &&
          lib.lookup !== 'notAsked' &&
          lib.lookup !== 'pending'
        ) {
          return state;
        }

        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      assert.fail('The view did not settle.');
    };

    await mkdir(projectFolder, { recursive: true });
    await writeFile(
      pomPath,
      `<project>
  <modelVersion>4.0.0</modelVersion>
  <groupId>org.example.integration</groupId>
  <artifactId>app</artifactId>
  <version>1</version>
  <dependencies>
    <dependency>
      <groupId>org.example.integration</groupId>
      <artifactId>lib</artifactId>
      <version>1.0</version>
    </dependency>
  </dependencies>
</project>
`,
    );

    try {
      // A change and a credential both need trust, as every other manager's do.
      assert.ok(vscode.workspace.isTrusted, 'The integration workspace is trusted.');
      provider.resolveWebviewView(webviewView(messages));
      await provider.receive({ type: 'ready' });
      await provider.refresh({ clearCaches: true });

      const before = await settled('1.0');
      const lib = before.packages.find((entry) => entry.id === 'org.example.integration:lib');
      const project = before.projects.find((entry) => entry.name === 'app');

      assert.ok(lib && project, JSON.stringify(before.projects));
      assert.equal(lib.updateVersion, '2.0', JSON.stringify(lib));
      assert.equal(before.lookupPlace, 'corp (nexus.example.test)');
      assert.deepEqual(
        before.sources.map((source) => [source.name, source.location, source.queried]),
        [['corp', 'nexus.example.test', true]],
      );
      assert.ok(requests.length > 0);
      assert.ok(
        requests.every((request) => request.url.startsWith('https://nexus.example.test/maven/')),
      );
      assert.ok(
        requests.every(
          (request) =>
            request.authorization ===
            `Basic ${Buffer.from(`deploy:${password}`).toString('base64')}`,
        ),
      );
      assert.equal(JSON.stringify(messages).includes(password), false);

      await provider.receive({ file: 'user', type: 'openSettings' });
      assert.deepEqual(ui.opened, [vscode.Uri.file(settingsPath).toString()]);

      // Held, the artifact is left as it is by Update, and the view marks it.
      await provider.receive({
        held: true,
        id: 'org.example.integration:lib',
        projectUris: [project.uri],
        type: 'setHold',
      });
      assert.equal(
        lastState().packages.find((entry) => entry.id === 'org.example.integration:lib')
          ?.installs[0]?.held,
        'here',
      );
      await provider.receive({
        ids: ['org.example.integration:lib'],
        projectUris: [project.uri],
        type: 'updatePackages',
      });
      assert.match(await readFile(pomPath, 'utf8'), /<version>1\.0<\/version>/u);

      // Released, the same Update moves it.
      await provider.receive({
        held: false,
        id: 'org.example.integration:lib',
        projectUris: [project.uri],
        type: 'setHold',
      });
      await provider.receive({
        ids: ['org.example.integration:lib'],
        projectUris: [project.uri],
        type: 'updatePackages',
      });
      const after = await settled('2.0');

      assert.match(await readFile(pomPath, 'utf8'), /<version>2\.0<\/version>/u);
      assert.equal(
        after.packages.find((entry) => entry.id === 'org.example.integration:lib')?.updateVersion,
        undefined,
      );
      assert.deepEqual(ui.errors, []);
    } finally {
      provider.dispose();
      subscriptions.forEach((subscription) => subscription.dispose());
      await rm(projectFolder, { force: true, recursive: true });
    }
  });
});

function fakeUi(): {
  readonly errors: string[];
  readonly opened: string[];
  readonly ui: UserInteraction;
  readonly warnings: string[];
} {
  const errors: string[] = [];
  const opened: string[] = [];
  const warnings: string[] = [];

  return {
    errors,
    opened,
    ui: {
      confirm: () => Promise.resolve(true),
      openFile: (uri) => {
        opened.push(uri.toString());
        return Promise.resolve();
      },
      pickMany: () => Promise.resolve(undefined),
      showError: (message) => errors.push(message),
      showInformation: () => undefined,
      showWarning: (message) => warnings.push(message),
      withProgress: (_title, task) => task(() => false),
    },
    warnings,
  };
}

function webviewView(messages: ExtensionToWebviewMessage[]): vscode.WebviewView {
  return {
    onDidDispose: () => new vscode.Disposable(() => undefined),
    webview: {
      asWebviewUri: (uri: vscode.Uri) => uri,
      cspSource: 'integration-test',
      html: '',
      onDidReceiveMessage: () => new vscode.Disposable(() => undefined),
      options: {},
      postMessage: (message: ExtensionToWebviewMessage) => {
        messages.push(message);
        return Promise.resolve(true);
      },
    },
  } as unknown as vscode.WebviewView;
}
