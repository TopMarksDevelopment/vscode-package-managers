import { startWebview } from '../../../../src/family/webview/bootstrap';
import type { WebviewToExtensionMessage } from '../shared/messages';
import type { PersistedUiState } from './app';
import { PackageManagerApp } from './app';

startWebview<WebviewToExtensionMessage, PersistedUiState>(
  (root, host) => new PackageManagerApp(root, host),
  { type: 'ready' },
);
