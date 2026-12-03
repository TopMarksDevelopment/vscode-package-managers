/** What a manager's webview app needs from VS Code: persisted UI state and a line to the host. */
export interface HostBridge<Message, State> {
  readonly getState: () => unknown;
  readonly post: (message: Message) => void;
  readonly setState: (state: State) => void;
}

interface VsCodeApi<Message, State> {
  getState(): unknown;
  postMessage(message: Message): void;
  setState(state: State): void;
}

declare function acquireVsCodeApi<Message, State>(): VsCodeApi<Message, State>;

/**
 * Connects an app to the webview host: hands it the bridge, forwards every host message to it, and
 * tells the host the view is ready to receive state.
 */
export function startWebview<Message extends { readonly type: string }, State>(
  createApp: (
    root: HTMLElement,
    bridge: HostBridge<Message, State>,
  ) => {
    handleMessage(data: unknown): void;
  },
  ready: Message,
): void {
  const vscode = acquireVsCodeApi<Message, State>();
  const root = document.getElementById('app');

  if (!root) {
    throw new Error('Missing webview root element.');
  }

  const app = createApp(root, {
    getState: () => vscode.getState(),
    post: (message) => vscode.postMessage(message),
    setState: (state) => vscode.setState(state),
  });

  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    app.handleMessage(event.data);
  });

  vscode.postMessage(ready);
}
