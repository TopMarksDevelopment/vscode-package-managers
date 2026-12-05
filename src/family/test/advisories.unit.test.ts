import assert from 'node:assert/strict';

import { JSDOM } from 'jsdom';

import type { InstalledVersion } from '../webview/advisories';
import { renderInstalledAdvisories, renderVersionAdvisories } from '../webview/advisories';
import { el } from '../webview/dom';
import { highestSeverity, highestSeverityLabel } from '../webview/format';

const REDOS = { advisoryUrl: 'https://a.test/2', severity: 'moderate', title: 'ReDoS' } as const;
const SSRF = { advisoryUrl: 'https://a.test/1', severity: 'critical', title: 'SSRF' } as const;
const WEB: InstalledVersion = {
  projectName: 'web',
  version: '1.6.0',
  vulnerabilities: [REDOS, SSRF],
};
const API: InstalledVersion = { projectName: 'api', version: '1.6.0', vulnerabilities: [SSRF] };
const SAFE: InstalledVersion = { projectName: 'docs', version: '1.7.2', vulnerabilities: [] };

describe('the advisories of what is installed', () => {
  let dom: JSDOM;

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><body></body>');
    Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  });

  afterEach(() => {
    dom.window.close();
  });

  const draw = (installs: readonly InstalledVersion[]): HTMLElement | undefined =>
    renderInstalledAdvisories({
      installs,
      key: 'advisories',
      noun: 'installed',
      onToggle: () => undefined,
      open: false,
    });

  it('draws nothing when nothing installed is affected', () => {
    assert.equal(draw([SAFE]), undefined);
    assert.equal(draw([]), undefined);
  });

  it('says the worst severity in its header and colours its edge by it, while closed', () => {
    const notice = draw([WEB, SAFE]) as HTMLElement;

    assert.ok(notice.classList.contains('severity-critical'));
    assert.equal(
      notice.querySelector('.accordion-header')?.textContent,
      'Most severe: Critical The installed version has known vulnerabilities.',
    );
    assert.equal((notice.querySelector('.disclosure-panel') as HTMLElement).hidden, true);
  });

  it('counts an advisory once, most severe first, with every project and version it affects', () => {
    const notice = draw([WEB, API]) as HTMLElement;

    assert.deepEqual(
      [...notice.querySelectorAll('li')].map((item) => item.textContent),
      [
        'Critical severity SSRF: 1.6.0 in web, 1.6.0 in api',
        'Moderate severity ReDoS: 1.6.0 in web',
      ],
    );
  });

  it('names the first few projects an advisory affects, and every one behind Show all', () => {
    const many = Array.from({ length: 9 }, (_, index) => ({
      ...API,
      projectName: `p${String(index + 1)}`,
    }));
    const entry = (draw(many) as HTMLElement).querySelector('.vulnerability-list > li');

    assert.match(
      entry?.textContent ?? '',
      /^Critical severity SSRF: 1\.6\.0 in p1, 1\.6\.0 in p2, 1\.6\.0 in p3, 1\.6\.0 in p4, 1\.6\.0 in p5 and 4 more/u,
    );
    assert.equal(entry?.querySelectorAll('.show-all-list li').length, 9);
  });

  it('names a single severity without "most severe", and says versions when they differ', () => {
    const only = draw([API]) as HTMLElement;
    const several = draw([API, { ...WEB, version: '1.5.0' }]) as HTMLElement;

    assert.equal(only.querySelector('.badge')?.textContent, 'Critical severity');
    assert.match(several.textContent ?? '', /The installed versions have known vulnerabilities/u);
  });

  it('treats a moderate worst case as a warning, and a critical one as an error', () => {
    const moderate = draw([{ ...API, vulnerabilities: [REDOS] }]) as HTMLElement;

    assert.ok(moderate.classList.contains('severity-moderate'));
    assert.ok(moderate.querySelector('.badge.vulnerable.moderate'));
  });

  it('warns about a chosen version with its own count and severity', () => {
    const notice = renderVersionAdvisories({
      items: [el('li', {}, 'a'), el('li', {}, 'b')],
      key: 'advisories-version',
      onToggle: () => undefined,
      open: false,
      severities: ['low', 'high'],
      version: '2.0.0',
    }) as HTMLElement;

    assert.ok(notice.classList.contains('severity-high'));
    assert.match(
      notice.textContent ?? '',
      /Most severe: High Version 2\.0\.0 has 2 known vulnerabilities\./u,
    );
    assert.equal(
      renderVersionAdvisories({
        items: [],
        key: 'k',
        onToggle: () => undefined,
        open: false,
        severities: [],
        version: '1',
      }),
      undefined,
    );
  });
});

describe('severity words', () => {
  it('picks the worst, with unknown the least', () => {
    assert.equal(highestSeverity(['low', 'unknown', 'high']), 'high');
    assert.equal(highestSeverity(['unknown']), 'unknown');
    assert.equal(highestSeverity([]), undefined);
  });

  it('says "most severe" only when there are several advisories to compare', () => {
    assert.equal(highestSeverityLabel('high', 1), 'High severity');
    assert.equal(highestSeverityLabel('high', 3), 'Most severe: High');
    assert.equal(highestSeverityLabel('unknown', 3), 'Vulnerable');
  });
});
