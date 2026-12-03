import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

interface View {
  readonly id: string;
  readonly type: string;
  readonly visibility?: string;
}

interface MenuItem {
  readonly command: string;
  readonly group?: string;
  readonly when?: string;
}

interface Manifest {
  readonly contributes: {
    readonly commands?: { readonly command: string; readonly icon?: string }[];
    readonly menus?: Record<string, MenuItem[]>;
    readonly views?: Record<string, View[]>;
    readonly viewsContainers?: {
      readonly activitybar: { readonly id: string; readonly title: string }[];
    };
  };
}

const manifest = (name: string): Manifest =>
  JSON.parse(
    readFileSync(
      path.join(__dirname, '..', '..', '..', 'extensions', name, 'package.json'),
      'utf8',
    ),
  ) as Manifest;

describe('the suite manifests', () => {
  it('has one Activity Bar container, named for the suite', () => {
    const container = manifest('package-manager-container').contributes.viewsContainers
      ?.activitybar;

    assert.deepEqual(
      container?.map((entry) => [entry.id, entry.title]),
      [['topMarksPackageManagers', 'Top Marks Package Managers']],
    );
  });

  for (const [name, prefix] of [
    ['cargo', 'topMarksCargoPackageManager'],
    ['composer', 'topMarksComposerPackageManager'],
    ['go', 'topMarksGoPackageManager'],
    ['javascript', 'topMarksJavaScriptPackageManager'],
    ['maven', 'topMarksMavenPackageManager'],
    ['nuget', 'topMarksNuGetPackageManager'],
    ['python', 'topMarksPythonPackageManager'],
    ['dart', 'topMarksDartPackageManager'],
  ] as const) {
    it(`puts the ${name} filter button in the title bar, just before Refresh`, () => {
      const { commands, menus } = manifest(`${name}-package-manager`).contributes;
      const titleBar = menus?.['view/title'] ?? [];
      const order = (command: string): number =>
        Number(titleBar.find((item) => item.command === command)?.group?.split('@')[1]);
      const show = titleBar.find((item) => item.command === `${prefix}.showFilters`);
      const hide = titleBar.find((item) => item.command === `${prefix}.hideFilters`);

      // The webview reports these two keys (see the view provider), so the names are pinned here.
      assert.equal(
        show?.when,
        `view == ${prefix}.packages && ${prefix}.filtersAvailable && !${prefix}.filtersShown`,
      );
      assert.equal(
        hide?.when,
        `view == ${prefix}.packages && ${prefix}.filtersAvailable && ${prefix}.filtersShown`,
      );
      assert.equal(order(`${prefix}.showFilters`), order(`${prefix}.hideFilters`));
      assert.ok(order(`${prefix}.showFilters`) < order(`${prefix}.refresh`));
      assert.deepEqual(
        commands
          ?.filter((entry) => entry.command.endsWith('Filters'))
          .map((entry) => [entry.command, entry.icon]),
        [
          [`${prefix}.showFilters`, '$(filter)'],
          [`${prefix}.hideFilters`, '$(filter-filled)'],
        ],
      );
      assert.equal(menus?.commandPalette?.length, 2);
    });
  }

  for (const name of [
    'cargo',
    'composer',
    'dart',
    'go',
    'javascript',
    'maven',
    'nuget',
    'python',
  ]) {
    it(`contributes the ${name} view to that container, collapsed to begin with`, () => {
      // VS Code shows a lone view in a container expanded whatever this says, and collapses it
      // again when a second manager arrives, so one static value gives one view open and several
      // closed, which is what the sidebar has room for. It applies on first install only.
      const views = manifest(`${name}-package-manager`).contributes.views?.topMarksPackageManagers;

      assert.equal(views?.length, 1);
      assert.equal(views?.[0]?.type, 'webview');
      assert.equal(views?.[0]?.visibility, 'collapsed');
    });
  }
});

describe('the settings that name a program', () => {
  const properties = (name: string): Record<string, { scope?: string }> =>
    (
      JSON.parse(
        readFileSync(
          path.join(__dirname, '..', '..', '..', 'extensions', name, 'package.json'),
          'utf8',
        ),
      ) as { contributes: { configuration?: { properties: Record<string, { scope?: string }> } } }
    ).contributes.configuration?.properties ?? {};

  it('are machine-scoped, so a workspace cannot choose the program that runs in its folder', () => {
    const named = ['cargo', 'composer', 'dart', 'go', 'javascript', 'nuget', 'python'].flatMap(
      (manager) =>
        Object.entries(properties(`${manager}-package-manager`)).filter(([key]) =>
          /Path$/u.test(key),
        ),
    );

    // A guard on the guard: the settings this is about exist, so a rename does not empty the test.
    assert.deepEqual(
      named.map(([key]) => key),
      [
        'topMarksCargoPackageManager.cargoPath',
        'topMarksComposerPackageManager.composerPath',
        'topMarksDartPackageManager.dartPath',
        'topMarksDartPackageManager.flutterSdkPath',
        'topMarksGoPackageManager.goPath',
        'topMarksJavaScriptPackageManager.npmPath',
        'topMarksJavaScriptPackageManager.pnpmPath',
        'topMarksJavaScriptPackageManager.yarnPath',
        'topMarksJavaScriptPackageManager.bunPath',
        'topMarksNuGetPackageManager.dotnetPath',
        'topMarksPythonPackageManager.poetryPath',
        'topMarksPythonPackageManager.uvPath',
      ],
    );

    for (const [key, setting] of named) {
      assert.equal(setting.scope, 'machine', key);
    }
  });
});
