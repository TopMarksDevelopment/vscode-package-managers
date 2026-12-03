import * as vscode from 'vscode';

/**
 * What a manager's filter buttons in the view's title bar are told. The state is the webview's
 * (hiding the filters clears them there), so it is reported here and shown through two context
 * keys that the manifest's `when` clauses read: one button shows the filters, another hides them.
 */
export interface FiltersButtonState {
  /** False where hiding the filters would change nothing, such as Browse and Sources. */
  readonly available: boolean;
  readonly shown: boolean;
}

/** No webview, so no button: a closed view must not offer one that does nothing. */
export const NO_FILTERS_BUTTON: FiltersButtonState = { available: false, shown: true };

export async function setFiltersButton(
  commandPrefix: string,
  state: FiltersButtonState,
): Promise<void> {
  await Promise.all([
    vscode.commands.executeCommand(
      'setContext',
      `${commandPrefix}.filtersAvailable`,
      state.available,
    ),
    vscode.commands.executeCommand('setContext', `${commandPrefix}.filtersShown`, state.shown),
  ]);
}
