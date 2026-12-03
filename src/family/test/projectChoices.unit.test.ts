import assert from 'node:assert/strict';

import { JSDOM } from 'jsdom';

import { renderPackageRow } from '../webview/packageRow';
import type { ProjectChoice, ProjectChoicesModel } from '../webview/projectChoices';
import { renderProjectChoices } from '../webview/projectChoices';

const PROJECT: ProjectChoice = {
  canInstall: true,
  canUninstall: true,
  installed: true,
  name: 'app',
  notes: [],
  relativePath: 'app/composer.json',
  uri: 'file:///app/composer.json',
};

describe('project choices and package rows', () => {
  let dom: JSDOM;

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><body></body>');
    Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  });

  afterEach(() => {
    dom.window.close();
  });

  const render = (overrides: Partial<ProjectChoicesModel>): HTMLElement =>
    renderProjectChoices(
      {
        emptyMessage: 'None',
        projects: [PROJECT],
        selection: new Set([PROJECT.uri]),
        version: '1.2.3',
        writable: true,
        ...overrides,
      },
      {
        install: () => undefined,
        openFile: () => undefined,
        selectProjects: () => undefined,
        uninstall: () => undefined,
      },
    );
  const action = (section: HTMLElement, key: string): HTMLButtonElement =>
    section.querySelector(`[data-key="${key}"]`) as HTMLButtonElement;

  it('enables Install and Uninstall for a selected project when changes are allowed', () => {
    const section = render({});

    assert.equal(action(section, 'details-install').disabled, false);
    assert.equal(action(section, 'details-uninstall').disabled, false);
    assert.equal(section.querySelector('[data-key="read-only-reason"]'), null);
  });

  it('disables both and says why, as text and as the tooltip, when changes are not available', () => {
    const reason = 'Changes are not available yet';
    const section = render({ readOnlyReason: reason, writable: false });

    assert.equal(action(section, 'details-install').disabled, true);
    assert.equal(action(section, 'details-uninstall').disabled, true);
    assert.equal(action(section, 'details-install').title, reason);
    assert.equal(action(section, 'details-uninstall').title, reason);
    assert.equal(section.querySelector('[data-key="read-only-reason"]')?.textContent, reason);
  });

  it('says what is true of the projects once, behind a button in the heading, when given any', () => {
    let toggled = 0;
    const section = render({
      about: { lines: ['php >=8.1'], onToggle: () => (toggled += 1), open: false },
    });
    const button = section.querySelector('.section-heading [data-key="project-about"]');

    assert.equal(button?.getAttribute('aria-label'), 'About these projects');
    assert.equal((section.querySelector('#disclosure-project-about') as HTMLElement).hidden, true);
    (button as HTMLButtonElement).click();
    assert.equal(toggled, 1);
    assert.equal(
      render({ about: { lines: [], onToggle: () => undefined, open: true } }).querySelector(
        '[data-key="project-about"]',
      ),
      null,
    );
    assert.equal(render({}).querySelector('[data-key="project-about"]'), null);
  });

  describe('a project already on the version', () => {
    const THERE: ProjectChoice = { ...PROJECT, onVersion: true };
    const OTHER: ProjectChoice = { ...PROJECT, name: 'lib', uri: 'file:///lib/composer.json' };
    const draw = (
      projects: ProjectChoice[],
      overrides: Partial<ProjectChoicesModel> = {},
      installs: string[][] = [],
    ): HTMLElement =>
      renderProjectChoices(
        {
          emptyMessage: 'None',
          projects,
          selection: new Set(projects.map((project) => project.uri)),
          version: '1.2.3',
          writable: true,
          ...overrides,
        },
        {
          install: (uris) => installs.push(uris),
          openFile: () => undefined,
          selectProjects: () => undefined,
          uninstall: () => undefined,
        },
      );

    it('disables Install and says so on the button when every selected project is on it', () => {
      const installs: string[][] = [];
      const section = draw([THERE], {}, installs);

      assert.equal(action(section, 'details-install').textContent, 'Already on 1.2.3');
      assert.equal(action(section, 'details-install').disabled, true);
      assert.equal(action(section, 'details-uninstall').disabled, false);
      action(section, 'details-install').click();
      assert.deepEqual(installs, []);
    });

    it('acts on the other selected projects, and leaves the rows as they were, when there are several', () => {
      const installs: string[][] = [];
      const section = draw([THERE, OTHER], {}, installs);

      assert.equal(action(section, 'details-install').textContent, 'Update 1.2.3');
      // A line that came and went with the selection moved the rows under it.
      assert.equal(section.querySelectorAll('.project-note').length, 0);
      action(section, 'details-install').click();
      assert.deepEqual(installs, [[OTHER.uri]]);
    });

    it('keeps the button usable when the project on the version is not the one selected', () => {
      const section = draw([THERE, OTHER], { selection: new Set([OTHER.uri]) });

      assert.equal(action(section, 'details-install').textContent, 'Update 1.2.3');
      assert.equal(action(section, 'details-install').disabled, false);
    });

    it('keeps the reason a change is unavailable ahead of "already on"', () => {
      const reason = 'Wait for the current change to finish.';
      const section = draw([THERE], { readOnlyReason: reason, writable: false });

      assert.equal(action(section, 'details-install').textContent, 'Update 1.2.3');
      assert.equal(action(section, 'details-install').title, reason);
    });

    it('does not count a project that is blocked, whose reason is shown instead', () => {
      const section = draw([{ ...THERE, canInstall: false }]);

      assert.equal(action(section, 'details-install').textContent, 'Install 1.2.3');
      assert.equal(action(section, 'details-install').disabled, true);
    });
  });

  describe('the disclosure of further ways to install', () => {
    const FRESH: ProjectChoice = { ...PROJECT, installed: false, uri: 'file:///lib/composer.json' };
    const alternatives = [{ id: 'dev', phrase: 'as a dev dependency' }];
    const draw = (
      overrides: Partial<ProjectChoicesModel>,
      installs: [string[], string | undefined][] = [],
    ): HTMLElement =>
      renderProjectChoices(
        {
          alternatives,
          emptyMessage: 'None',
          projects: [PROJECT, FRESH],
          selection: new Set([PROJECT.uri, FRESH.uri]),
          version: '1.2.3',
          writable: true,
          ...overrides,
        },
        {
          install: (uris, chosen) => installs.push([uris, chosen]),
          openFile: () => undefined,
          selectProjects: () => undefined,
          toggleAlternatives: () => undefined,
          uninstall: () => undefined,
        },
      );

    it('is the second half of one button with Install, not a button of its own', () => {
      const section = draw({});
      const split = section.querySelector('.split-button') as HTMLElement;
      const more = action(section, 'details-install-more');

      assert.deepEqual(
        [...split.children].map((child) => child.getAttribute('data-key')),
        ['details-install', 'details-install-more'],
      );
      // The same colours as Install, which is not the secondary style, and a chevron, not a glyph.
      assert.equal(more.classList.contains('secondary'), false);
      assert.ok(more.querySelector('.codicon-chevron-down'));
      assert.ok(
        action(draw({ alternativesOpen: true }), 'details-install-more').querySelector(
          '.codicon-chevron-up',
        ),
      );
    });

    it('is unavailable, saying why, when none of the choices could be used, unless it is open', () => {
      const nothingFresh = { selection: new Set<string>() };
      const closed = action(draw(nothingFresh), 'details-install-more');
      const open = action(
        draw({ ...nothingFresh, alternativesOpen: true }),
        'details-install-more',
      );
      const readOnly = action(
        draw({
          readOnlyReason: 'Composer is missing',
          selection: new Set([FRESH.uri]),
          writable: false,
        }),
        'details-install-more',
      );

      assert.equal(closed.disabled, true);
      assert.match(closed.title, /does not declare the package/u);
      // An open panel keeps its button, so it can still be closed.
      assert.equal(open.disabled, false);
      assert.equal(readOnly.disabled, true);
      assert.equal(readOnly.title, 'Composer is missing');
      assert.equal(action(draw({}), 'details-install-more').disabled, false);
    });

    it('says why in the section, in text, not only as the tooltip of a button that cannot be focused', () => {
      const note =
        'More ways to install apply only to a project that does not declare the package yet.';
      const nothingFresh = draw({ selection: new Set<string>() });

      assert.equal(
        nothingFresh.querySelector('[data-key="alternatives-reason"]')?.textContent,
        note,
      );
      assert.equal(action(nothingFresh, 'details-install-more').title, note);
      assert.equal(draw({}).querySelector('[data-key="alternatives-reason"]'), null);
    });

    it('does not blame the projects when the real reason is another: nothing to install, or read-only', () => {
      // A read-only reason is already in the section; and with no version the note would be false.
      for (const overrides of [
        { readOnlyReason: 'Composer is missing', selection: new Set<string>(), writable: false },
        { selection: new Set<string>(), version: undefined },
      ] satisfies Partial<ProjectChoicesModel>[]) {
        const section = draw(overrides);

        assert.equal(section.querySelector('[data-key="alternatives-reason"]'), null);
        assert.doesNotMatch(
          action(section, 'details-install-more').title,
          /does not declare the package/u,
        );
      }
    });

    it('is a button that says whether it is open, and the choices are drawn only when it is', () => {
      const closed = draw({});
      const open = draw({ alternativesOpen: true });

      assert.equal(action(closed, 'details-install-more').getAttribute('aria-expanded'), 'false');
      assert.equal(action(closed, 'details-install-dev'), null);
      assert.equal(action(open, 'details-install-more').getAttribute('aria-expanded'), 'true');
      assert.equal(
        action(open, 'details-install-dev').textContent,
        'Install 1.2.3 as a dev dependency',
      );
    });

    it('applies only to the selected projects that do not declare the package', () => {
      const installs: [string[], string | undefined][] = [];

      action(draw({ alternativesOpen: true }, installs), 'details-install-dev').click();
      action(draw({}, installs), 'details-install').click();

      assert.deepEqual(installs, [
        [[FRESH.uri], 'dev'],
        [[PROJECT.uri, FRESH.uri], undefined],
      ]);
    });

    it('is disabled, and says why, when every selected project already declares it', () => {
      const section = draw({ alternativesOpen: true, selection: new Set([PROJECT.uri]) });

      assert.equal(action(section, 'details-install-dev').disabled, true);
      assert.match(
        action(section, 'details-install-dev').title,
        /does not declare the package yet/u,
      );
    });

    it('is not drawn for a manager that offers none, or that does not wire the toggle', () => {
      assert.equal(action(draw({ alternatives: [] }), 'details-install-more'), null);
      assert.equal(action(render({ alternatives }), 'details-install-more'), null);
    });
  });

  describe('what a project has', () => {
    const FRESH: ProjectChoice = { ...PROJECT, installed: false, uri: 'file:///lib/composer.json' };
    const states = (section: HTMLElement): HTMLElement[] => [
      ...section.querySelectorAll<HTMLElement>('.project-choice label > :last-child'),
    ];

    it('gives the installed version a chip with a tick, and "Not installed" plain text', () => {
      const [installed, absent] = states(
        render({
          projects: [{ ...PROJECT, installedLabel: '^3.5 → 3.12.1' }, FRESH],
          selection: new Set(),
        }),
      );

      assert.equal(installed?.className, 'version installed');
      assert.equal(installed?.textContent, '^3.5 → 3.12.1');
      assert.ok(installed?.querySelector('.codicon-check'));
      assert.equal(absent?.className, 'not-installed');
      assert.equal(absent?.textContent, 'Not installed');
      // Two things that mean opposite things must not share a style.
      assert.equal(absent?.classList.contains('version'), false);
    });

    it('still says it is installed when the manager sends no label', () => {
      const [installed] = states(render({ selection: new Set() }));

      assert.equal(installed?.textContent, 'Installed');
    });
  });

  describe('telling projects of the same name apart', () => {
    const TWIN: ProjectChoice = {
      ...PROJECT,
      relativePath: 'tools/composer.json',
      uri: 'file:///tools/composer.json',
    };
    const names = (section: HTMLElement): (string | null)[] =>
      [...section.querySelectorAll('.project-name')].map((name) => name.textContent);

    it('puts the path in the text only when the name alone would not do, and never in a tooltip', () => {
      const same = render({ projects: [PROJECT, TWIN] });
      const different = render({ projects: [PROJECT, { ...TWIN, name: 'tools' }] });

      assert.deepEqual(names(same), ['app (app/composer.json)', 'app (tools/composer.json)']);
      assert.deepEqual(names(different), ['app', 'tools']);
      assert.equal(same.querySelector('.project-name[title]'), null);
    });
  });

  it('shows no version text for a package row with no installed version', () => {
    const row = renderPackageRow(
      { id: 'a/b', key: 'browse:a/b', placeholder: 'C', projects: [], versions: [] },
      () => undefined,
    );

    assert.equal(row.querySelector('.package-versions')?.textContent, '');
    assert.equal(row.querySelector('.version'), null);
  });
});
