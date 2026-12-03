import type * as VsCode from 'vscode';

/** The values of VS Code's `http.proxySupport` setting. */
export type ProxySupport = 'off' | 'on' | 'fallback' | 'override';

const MODES: readonly string[] = ['off', 'on', 'fallback', 'override'];

/**
 * VS Code's `http.proxySupport` as the extension host reads it now, which is what its patch of
 * `http.request` and `https.request` goes by on every request; undefined outside VS Code. `vscode`
 * is loaded here, when asked, rather than imported, so the transport runs, and is tested, without it.
 */
export function vsCodeProxySupport(): ProxySupport | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded lazily, see above
    const vscode = require('vscode') as typeof VsCode;
    const value = vscode.workspace.getConfiguration('http').get<string>('proxySupport');

    return value !== undefined && MODES.includes(value) ? (value as ProxySupport) : undefined;
  } catch {
    return undefined;
  }
}
