// The extension-host side of the contrast audit: opens a webview that loads one manager's real
// bundle and stylesheet at the width of a sidebar, answers the messages that bundle sends from a
// fixture, and writes what the page reports. Plain CommonJS because VS Code loads it directly.
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

const FRAME_WIDTH = 300;

exports.run = async function run() {
  const manager = process.env.CONTRAST_MANAGER;
  const media = process.env.CONTRAST_MEDIA;
  const out = process.env.CONTRAST_OUT;
  const scripts = path.resolve(__dirname, '..');
  const fixtures = require(path.join(scripts, 'fixtures', `${manager}.cjs`));
  const source = (file) => fs.readFileSync(path.join(scripts, file), 'utf8');
  // `export` is a module keyword; the page takes the functions as plain declarations.
  const plain = (file) => source(file).replace(/^export /gmu, '');

  const panel = vscode.window.createWebviewPanel(
    'contrastAudit',
    'Contrast audit',
    vscode.ViewColumn.One,
    { enableScripts: true, localResourceRoots: [vscode.Uri.file(media)] },
  );
  const uri = (...parts) => panel.webview.asWebviewUri(vscode.Uri.file(path.join(media, ...parts)));
  const nonce = 'audit';
  let current = fixtures.initial;

  panel.webview.html = `<!doctype html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src ${panel.webview.cspSource}; img-src ${panel.webview.cspSource} data:; style-src ${panel.webview.cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${uri('codicons', 'codicon.css')}">
<link rel="stylesheet" href="${uri('main.css')}">
</head><body>
<div style="width:${FRAME_WIDTH}px"><div id="app"></div></div>
<script nonce="${nonce}">
  // The app takes the one allowed handle, so the driver is given the same one.
  const original = acquireVsCodeApi;
  const handle = original();
  window.acquireVsCodeApi = () => handle;
</script>
<script nonce="${nonce}" src="${uri('main.js')}"></script>
<script nonce="${nonce}">
${plain('probe.mjs')}
${plain('driver.mjs')}
drive(${JSON.stringify(fixtures.plan)}, handle);
</script>
</body></html>`;

  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The page did not finish in time.')), 120000);

    panel.webview.onDidReceiveMessage(async (message) => {
      if (message.type === 'audit-done') {
        clearTimeout(timer);
        resolve(message);
        return;
      }

      if (message.type === 'audit-state') {
        current = message.name;
      }

      for (const reply of fixtures.reply(message, current)) {
        await panel.webview.postMessage(reply);
      }
    });
  });

  const result = await done;
  fs.writeFileSync(
    out,
    JSON.stringify({
      manager,
      frameWidth: FRAME_WIDTH,
      notDrawn: fixtures.notDrawn ?? {},
      ...result,
    }),
  );
  panel.dispose();
};
