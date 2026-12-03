import * as vscode from 'vscode';

/** A button on a notification, such as "Show Output"; choosing it runs `run`. */
export interface NotificationAction {
  readonly label: string;
  readonly run: () => void;
}

/** The prompts and notifications the package manager shows, replaceable in tests. */
export interface UserInteraction {
  confirm(message: string, detail: string | undefined, confirmLabel: string): Promise<boolean>;
  /** With `line` (zero-based), the cursor is put there; without, the file opens at the top. */
  openFile(uri: vscode.Uri, line?: number): Promise<void>;
  /** Choose any number of items; the ids of those left ticked, or undefined when dismissed. */
  pickMany(
    title: string,
    items: readonly {
      readonly description?: string;
      readonly id: string;
      readonly label: string;
      readonly picked: boolean;
    }[],
  ): Promise<string[] | undefined>;
  /** Notifications are not awaited: their promises settle only when the user dismisses them. */
  showError(message: string, action?: NotificationAction): void;
  showInformation(message: string): void;
  showWarning(message: string, action?: NotificationAction): void;
  /**
   * With `cancellable`, the notification has a Cancel button, and the task is told whether it was
   * pressed. Stopping what the task is doing is the task's to decide; Cancel only asks.
   */
  withProgress<T>(
    title: string,
    task: (cancelled: () => boolean) => Promise<T>,
    options?: { readonly cancellable?: boolean },
  ): Promise<T>;
}

function actionLabels(action: NotificationAction | undefined): string[] {
  return action ? [action.label] : [];
}

function offerAction(choice: Thenable<string | undefined>, action: NotificationAction | undefined) {
  void choice.then((chosen) => {
    if (action && chosen === action.label) {
      action.run();
    }
  });
}

export const vscodeUserInteraction: UserInteraction = {
  async confirm(message, detail, confirmLabel) {
    const choice = await vscode.window.showWarningMessage(
      message,
      { modal: true, ...(detail ? { detail } : {}) },
      confirmLabel,
    );
    return choice === confirmLabel;
  },

  async openFile(uri, line) {
    await vscode.window.showTextDocument(uri, {
      preview: false,
      ...(line === undefined ? {} : { selection: new vscode.Range(line, 0, line, 0) }),
    });
  },

  async pickMany(title, items) {
    const chosen = await vscode.window.showQuickPick(
      items.map((item) => ({ ...item, description: item.description ?? '' })),
      { canPickMany: true, placeHolder: title, title },
    );
    return chosen?.map((item) => item.id);
  },

  showError(message, action) {
    offerAction(vscode.window.showErrorMessage(message, ...actionLabels(action)), action);
  },

  showInformation(message) {
    void vscode.window.showInformationMessage(message);
  },

  showWarning(message, action) {
    offerAction(vscode.window.showWarningMessage(message, ...actionLabels(action)), action);
  },

  withProgress(title, task, options) {
    return Promise.resolve(
      vscode.window.withProgress(
        {
          cancellable: options?.cancellable === true,
          location: vscode.ProgressLocation.Notification,
          title,
        },
        (_progress, token) => task(() => token.isCancellationRequested),
      ),
    );
  },
};
