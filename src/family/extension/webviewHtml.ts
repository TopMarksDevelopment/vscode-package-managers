import { randomBytes } from 'node:crypto';

export interface WebviewHtmlOptions {
  readonly codiconsUri: string;
  readonly cspSource: string;
  readonly scriptUri: string;
  readonly stylesheetUri: string;
  readonly title: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/**
 * The webview document. Scripts run only with a per-render nonce, fonts only from packaged resources
 * and images only from packaged resources or `data:` URIs produced by the extension host, never from
 * remote hosts. `default-src` does not cover `base-uri` or `form-action`, so they are named: a page
 * that cannot be rebased or submit a form has nowhere to send what it holds. Every value is
 * escaped, though today each is the extension's own.
 */
export function renderWebviewHtml(options: WebviewHtmlOptions): string {
  const nonce = randomBytes(16).toString('base64');

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src ${escapeHtml(options.cspSource)}; img-src ${escapeHtml(options.cspSource)} data:; style-src ${escapeHtml(options.cspSource)}; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none';">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <link rel="stylesheet" href="${escapeHtml(options.codiconsUri)}">
    <link rel="stylesheet" href="${escapeHtml(options.stylesheetUri)}">
    <title>${escapeHtml(options.title)}</title>
  </head>
  <body>
    <div id="app"></div>
    <script nonce="${nonce}" src="${escapeHtml(options.scriptUri)}"></script>
  </body>
</html>`;
}
