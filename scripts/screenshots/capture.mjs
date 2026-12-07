// Takes the documentation screenshots from a real VS Code with the extensions loaded, against the
// made-up projects in ./demo-workspaces, so they can be taken again for each release.
//
//   npm run compile && npm run screenshots           every shot in ./shots.mjs
//   npm run screenshots -- --only javascript         the shots whose file path contains a word
//
// Lookups are live: the registries and OSV answer, so versions and advisories are today's. On
// Linux with no display the script runs itself again under `xvfb-run`. It is not part of
// `npm run check` or CI: it needs the network and a window, and its output is reviewed by eye.
import { Buffer } from 'node:buffer';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { downloadAndUnzipVSCode } from '@vscode/test-electron';

import { connect } from './cdp.mjs';
import { optimisePng } from './png.mjs';
import { SHOTS } from './shots.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');

// One step of VS Code zoom (120%) at twice the pixel density, so text stays legible when a README
// shows the image at half its width. Dark Modern only: the Marketplace cannot swap images by theme.
const SETTINGS = {
  'chat.disableAIFeatures': true,
  'extensions.ignoreRecommendations': true,
  'git.enabled': false,
  'security.workspace.trust.enabled': false,
  'telemetry.telemetryLevel': 'off',
  'update.mode': 'none',
  'window.restoreWindows': 'none',
  'window.titleBarStyle': 'custom',
  'window.zoomLevel': 1,
  'workbench.colorTheme': 'Default Dark Modern',
  'workbench.secondarySideBar.defaultVisibility': 'hidden',
  'workbench.startupEditor': 'none',
  'workbench.tips.enabled': false,
};
const DEVICE_SCALE = 2;

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  // Big enough for the largest window at twice the density.
  const result = spawnSync(
    'xvfb-run',
    ['-a', '-s', '-screen 0 3840x2400x24', process.execPath, ...process.argv.slice(1)],
    { stdio: 'inherit' },
  );
  process.exit(result.status ?? 1);
}

const only = process.argv.includes('--only')
  ? process.argv[process.argv.indexOf('--only') + 1]
  : undefined;

/** Started from a VS Code terminal, the inherited variables would make the new window a CLI call. */
for (const name of Object.keys(process.env)) {
  if (name === 'ELECTRON_RUN_AS_NODE' || name.startsWith('VSCODE_')) {
    Reflect.deleteProperty(process.env, name);
  }
}

const executable = await downloadAndUnzipVSCode(process.env.SCREENSHOTS_VSCODE_VERSION ?? 'stable');

for (const shot of SHOTS.filter((candidate) => !only || candidate.file.includes(only))) {
  await take(shot);
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitFor(what, check, timeout = 60_000) {
  const end = Date.now() + timeout;

  while (Date.now() < end) {
    const value = await check().catch(() => undefined);

    if (value) {
      return value;
    }

    await sleep(250);
  }

  throw new Error(`Timed out waiting for ${what}`);
}

/**
 * Electron's DevTools endpoint cannot size a window, so this asks the main process, through its
 * Node inspector, as Playwright does.
 */
async function resizeWindow(inspectPort, { width, height }) {
  const [target] = await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json();
  const main = await connect(target.webSocketDebuggerUrl);
  await main.evaluate(`(() => {
    const { BrowserWindow } = process.getBuiltinModule('module').createRequire(process.execPath)('electron');
    const [window] = BrowserWindow.getAllWindows();
    window.unmaximize();
    window.setBounds({ x: 0, y: 0, width: ${width}, height: ${height} });
  })()`);
  main.close();
}

/** @param {import('./shots.mjs').Shot} shot */
async function take(shot) {
  const userData = mkdtempSync(path.join(tmpdir(), 'top-marks-screenshots-'));
  mkdirSync(path.join(userData, 'User'), { recursive: true });
  writeFileSync(path.join(userData, 'User', 'settings.json'), JSON.stringify(SETTINGS));
  const port = await freePort();
  const inspectPort = await freePort();
  const code = spawn(
    executable,
    [
      `--remote-debugging-port=${port}`,
      `--inspect=${inspectPort}`,
      `--force-device-scale-factor=${DEVICE_SCALE}`,
      `--user-data-dir=${userData}`,
      `--extensions-dir=${path.join(userData, 'extensions')}`,
      '--disable-workspace-trust',
      '--skip-release-notes',
      '--skip-welcome',
      '--new-window',
      // Root in a container; without it Chromium refuses to start there.
      ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
      ...['package-manager-container', ...shot.extensions].map(
        (name) => `--extensionDevelopmentPath=${path.join(root, 'extensions', name)}`,
      ),
      path.join(here, 'demo-workspaces', shot.workspace),
    ],
    { stdio: 'ignore' },
  );

  try {
    const target = await waitFor('the VS Code window', async () => {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      return targets.find((item) => item.type === 'page' && item.url.includes('workbench'));
    });
    const page = await connect(target.webSocketDebuggerUrl);
    const frames = new Map();
    page.on((message) => {
      // A frame attaches before it navigates, so its address arrives as a change.
      if (message.method === 'Target.attachedToTarget') {
        frames.set(message.params.targetInfo.targetId, {
          session: message.params.sessionId,
          url: message.params.targetInfo.url,
        });
      } else if (message.method === 'Target.targetInfoChanged') {
        const frame = frames.get(message.params.targetInfo.targetId);

        if (frame) {
          frame.url = message.params.targetInfo.url;
        }
      }
    });
    await page.send('Target.setAutoAttach', {
      autoAttach: true,
      flatten: true,
      waitForDebuggerOnStart: false,
    });
    await waitFor('the workbench', () =>
      page.evaluate(`!!document.querySelector('.monaco-workbench .part.activitybar')`),
    );
    await resizeWindow(inspectPort, shot.window);
    await sleep(2000);

    const ui = drive(page, frames);
    await ui.command('Notifications: Clear All Notifications');
    await ui.command('View: Show Top Marks Package Managers');

    if (shot.open) {
      await ui.quickOpen(shot.open);
    }

    await ui.widenSidebar(shot.sidebarWidth);

    if (shot.manager) {
      await ui.command(`${shot.manager.title}: Focus Package Manager`);
      const view = await ui.webview(shot.manager.id);

      if (shot.tab) {
        await view.click(`[role="tab"]`, shot.tab);
        await view.settle();
      }

      if (shot.select) {
        await view.click('.package-row .package-name', shot.select);
        await view.settle();
      }

      // Not every package has advisories to open; the shot is still useful without them.
      if (shot.expand) {
        const opened = await view
          .click('button[aria-expanded="false"]', shot.expand, { timeout: 10_000, within: true })
          .catch(() => false);

        if (opened) {
          await view.settle();
        } else {
          console.warn(`${shot.file}: nothing to open for "${shot.expand}"`);
        }
      }
    }

    if (shot.highlightContainer) {
      await page.evaluate(`(() => {
        const item = [...document.querySelectorAll('.activitybar .action-item')]
          .find((element) => element.querySelector('[aria-label^="Top Marks Package Managers"]'));
        item.style.outline = '2px solid #f9a825';
        item.style.outlineOffset = '-2px';
        item.style.borderRadius = '6px';
      })()`);
    }

    // A manager's startup check can raise a notification while the view loads.
    await ui.command('Notifications: Clear All Notifications');
    // Away from every hover effect, then let the last transitions finish.
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
    await sleep(1500);

    const clip = await page.evaluate(
      `(${cropArea.toString()})(${JSON.stringify(shot.crop)}, ${DEVICE_SCALE})`,
    );
    const { data } = await page.send('Page.captureScreenshot', {
      captureBeyondViewport: false,
      clip: { ...clip, scale: 1 },
      format: 'png',
    });
    const file = path.join(root, shot.file);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, optimisePng(Buffer.from(data, 'base64')));
    console.log(`${shot.file}  ${Math.round(statSync(file).size / 1024)} KB`);
    page.close();
  } finally {
    code.kill();
    await sleep(1000);
    rmSync(userData, { force: true, maxRetries: 5, recursive: true, retryDelay: 200 });
  }
}

/**
 * Runs in the workbench: the rectangle to keep, in CSS pixels. `sidebar` is the activity bar and
 * the side bar, `window` everything but the title and status bars; both stop at `bottom` when the
 * content ends earlier.
 *
 * @param {{ area: 'sidebar' | 'window', bottom?: 'lastViewHeader' }} crop
 * @param {number} deviceScale
 */
/* global document, window -- cropArea is serialised and runs in the workbench page. */
function cropArea(crop, deviceScale) {
  const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
  const top = rect('.part.titlebar').bottom;
  let bottom = rect('.part.statusbar').top;

  if (crop.bottom === 'lastViewHeader') {
    const headers = [...document.querySelectorAll('.part.sidebar .pane-header')];
    bottom = Math.min(
      bottom,
      Math.max(...headers.map((h) => h.getBoundingClientRect().bottom)) + 12,
    );
  }

  const right = crop.area === 'sidebar' ? rect('.part.sidebar').right : window.innerWidth;
  // VS Code zooms the page, but the screenshot's clip is in unzoomed pixels.
  const zoom = window.devicePixelRatio / deviceScale;
  return { height: (bottom - top) * zoom, width: right * zoom, x: 0, y: top * zoom };
}

function drive(page, frames) {
  const key = async (key, code, keyCode, modifiers = 0) => {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await page.send('Input.dispatchKeyEvent', {
        code,
        key,
        modifiers,
        type,
        windowsVirtualKeyCode: keyCode,
      });
    }
  };
  const quickPick = async (text) => {
    await waitFor('the quick input', () =>
      page.evaluate(
        `!!document.querySelector('.quick-input-widget:not([style*="display: none"])')`,
      ),
    );
    await page.send('Input.insertText', { text });
    await sleep(800);
    await key('Enter', 'Enter', 13);
    await sleep(800);
  };

  return {
    async command(title) {
      await key('F1', 'F1', 112);
      await quickPick(title);
    },
    /** Quick Open finds nothing until the workspace's files are indexed, so it tries again. */
    async quickOpen(file) {
      const opened = `!!document.querySelector('.tabs-container .tab[data-resource-name=${JSON.stringify(path.basename(file))}]')`;

      for (let attempt = 1; attempt <= 5; attempt++) {
        await key('p', 'KeyP', 80, 2);
        await quickPick(file);

        if (
          await waitFor(`${file} to open`, () => page.evaluate(opened), 5000).catch(() => false)
        ) {
          return;
        }

        await key('Escape', 'Escape', 27);
      }

      throw new Error(`Could not open ${file}`);
    },
    async widenSidebar(width) {
      const sash = await page.evaluate(`(() => {
        const r = document.querySelector('.part.sidebar').getBoundingClientRect();
        return { x: r.right, y: r.top + r.height / 2, width: r.width };
      })()`);
      const to = sash.x + (width - sash.width);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sash.x, y: sash.y });
      await page.send('Input.dispatchMouseEvent', {
        button: 'left',
        clickCount: 1,
        type: 'mousePressed',
        x: sash.x,
        y: sash.y,
      });

      for (let step = 1; step <= 10; step++) {
        const x = sash.x + ((to - sash.x) * step) / 10;
        await page.send('Input.dispatchMouseEvent', {
          button: 'left',
          type: 'mouseMoved',
          x,
          y: sash.y,
        });
      }

      await page.send('Input.dispatchMouseEvent', {
        button: 'left',
        clickCount: 1,
        type: 'mouseReleased',
        x: to,
        y: sash.y,
      });
    },
    /** The manager's webview, once its first state has arrived and its lookups have finished. */
    async webview(extensionId) {
      const session = await waitFor(
        `the ${extensionId} webview`,
        async () =>
          [...frames.values()].find(({ url }) => url.includes(`extensionId=${extensionId}`))
            ?.session,
      );
      // The extension's page is a same-origin frame inside VS Code's webview host page.
      const inner = (body) =>
        page.evaluate(
          `(() => { const document = window.document.querySelector('iframe')?.contentDocument;
            if (!document) { return undefined; } ${body} })()`,
          session,
        );
      const view = {
        /** The first match whose text starts with `text`, or holds it when `within`. */
        async click(selector, text, { timeout = 60_000, within = false } = {}) {
          const clicked = await waitFor(
            `"${text}" in ${extensionId}`,
            () =>
              inner(`const match = [...document.querySelectorAll(${JSON.stringify(selector)})]
              .find((element) => element.textContent.trim().toLowerCase()
                .${within ? 'includes' : 'startsWith'}(${JSON.stringify(text.toLowerCase())}));
              (match?.closest('button') ?? match)?.click(); return !!match;`),
            timeout,
          );
          return clicked;
        },
        async settle() {
          let last = '';
          let stableSince = Date.now();
          await waitFor(
            `${extensionId} to finish its lookups`,
            async () => {
              const snapshot = await inner(`return document.querySelector('[role="tab"]') &&
              !document.querySelector('.codicon-loading, .loading-row')
              ? document.body.innerText : '';`);

              if (!snapshot || snapshot !== last) {
                last = snapshot ?? '';
                stableSince = Date.now();
                return false;
              }

              return Date.now() - stableSince > 2500;
            },
            120_000,
          );
        },
      };
      await view.settle();
      return view;
    },
  };
}
