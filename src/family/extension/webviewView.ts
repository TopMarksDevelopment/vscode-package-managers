import * as vscode from 'vscode';

import { renderWebviewHtml } from './webviewHtml';

export { receiveWebviewMessage } from './webviewMessage';
export type { ReceiveOptions } from './webviewMessage';

export interface MountedWebviewOptions {
  readonly extensionUri: vscode.Uri;
  /** Folders under the extension, beyond `media`, whose files the webview may load. */
  readonly extraResourceFolders?: readonly string[];
  readonly onDispose: () => void;
  readonly onMessage: (message: unknown) => void;
  readonly subscriptions: vscode.Disposable[];
  readonly title: string;
}

/**
 * The steps every manager takes to host its webview view: scripts on, resources limited to the
 * extension's own folders, the shared document and stylesheet, and the message and dispose wiring.
 * The manager still owns what the messages mean and what its state is.
 */
export function mountWebviewView(view: vscode.WebviewView, options: MountedWebviewOptions): void {
  const asset = (...segments: string[]): string =>
    view.webview
      .asWebviewUri(vscode.Uri.joinPath(options.extensionUri, 'media', ...segments))
      .toString();

  view.webview.options = {
    enableScripts: true,
    localResourceRoots: [
      ...(options.extraResourceFolders ?? []).map((folder) =>
        vscode.Uri.joinPath(options.extensionUri, folder),
      ),
      vscode.Uri.joinPath(options.extensionUri, 'media'),
    ],
  };
  view.webview.html = renderWebviewHtml({
    codiconsUri: asset('codicons', 'codicon.css'),
    cspSource: view.webview.cspSource,
    scriptUri: asset('main.js'),
    stylesheetUri: asset('main.css'),
    title: options.title,
  });
  view.webview.onDidReceiveMessage(options.onMessage, undefined, options.subscriptions);
  view.onDidDispose(options.onDispose, undefined, options.subscriptions);
}
