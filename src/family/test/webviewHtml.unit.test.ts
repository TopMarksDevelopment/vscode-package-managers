import assert from 'node:assert/strict';

import { renderWebviewHtml } from '../extension/webviewHtml';

const OPTIONS = {
  codiconsUri: 'vscode-resource://x/codicons/codicon.css',
  cspSource: 'vscode-webview://abc',
  scriptUri: 'vscode-resource://x/main.js',
  stylesheetUri: 'vscode-resource://x/main.css',
  title: 'Top Marks Example Package Manager',
};

function policyOf(html: string): Map<string, string> {
  const content = /http-equiv="Content-Security-Policy" content="([^"]*)"/u.exec(html)?.[1] ?? '';

  return new Map(
    content
      .split(';')
      .map((directive) => directive.trim())
      .filter(Boolean)
      .map((directive) => {
        const [name = '', ...sources] = directive.split(/\s+/u);
        return [name, sources.join(' ')] as const;
      }),
  );
}

describe('renderWebviewHtml', () => {
  it('lets nothing load but what the extension packaged, and a script only with its nonce', () => {
    const html = renderWebviewHtml(OPTIONS);
    const policy = policyOf(html);
    const nonce = /nonce-([A-Za-z0-9+/=]+)'/u.exec(policy.get('script-src') ?? '')?.[1];

    assert.equal(policy.get('default-src'), "'none'");
    assert.equal(policy.get('script-src'), `'nonce-${nonce ?? ''}'`);
    assert.ok(nonce && nonce.length >= 22, 'a nonce of at least 128 bits');
    assert.ok(html.includes(`<script nonce="${nonce ?? ''}" src="`));
    assert.equal(policy.get('style-src'), OPTIONS.cspSource);
    assert.equal(policy.get('font-src'), OPTIONS.cspSource);
    assert.equal(policy.get('img-src'), `${OPTIONS.cspSource} data:`);
  });

  it('allows no inline script, no eval, no remote host and no wildcard anywhere', () => {
    const everything = [...policyOf(renderWebviewHtml(OPTIONS)).values()].join(' ');

    assert.doesNotMatch(everything, /unsafe-inline|unsafe-eval|https?:|\*/u);
  });

  it('does not let a page base its links on another address, or submit a form', () => {
    const policy = policyOf(renderWebviewHtml(OPTIONS));

    assert.equal(policy.get('base-uri'), "'none'");
    assert.equal(policy.get('form-action'), "'none'");
  });

  it('gives each render its own nonce', () => {
    const nonces = new Set(
      Array.from({ length: 20 }, () => policyOf(renderWebviewHtml(OPTIONS)).get('script-src')),
    );

    assert.equal(nonces.size, 20);
  });

  it('writes what it is given into the page as text and attribute values, never as markup', () => {
    const html = renderWebviewHtml({
      ...OPTIONS,
      scriptUri: 'vscode-resource://x/main.js"></script><script>alert(1)</script>',
      title: '</title><script>alert(1)</script>',
    });

    assert.doesNotMatch(html, /<script>alert/u);
    assert.doesNotMatch(html, /<\/title><script/u);
    assert.match(html, /<title>&lt;\/title&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/title>/u);
  });
});
