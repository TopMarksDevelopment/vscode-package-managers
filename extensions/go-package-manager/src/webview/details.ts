import { renderInstalledAdvisories } from '../../../../src/family/webview/advisories';
import { renderDetailsHeader } from '../../../../src/family/webview/detailsHeader';
import { el } from '../../../../src/family/webview/dom';
import { packageIcon } from '../../../../src/family/webview/packageRow';
import type { ProjectChoice } from '../../../../src/family/webview/projectChoices';
import {
  groupInstallsByProject,
  renderProjectChoices,
} from '../../../../src/family/webview/projectChoices';
import type {
  InstalledPackage,
  PackageDetails,
  PackageInstall,
  PackageVersionDetails,
  ProjectSummary,
} from '../shared/model';
import { isValidVersion } from '../shared/names';
import { describeDeclaration, distinct, PLACEHOLDER } from './lists';

export interface DetailsModel {
  /** Whether the advisories are showing; the app keeps it, because every state post draws again. */
  readonly advisoriesOpen: boolean;
  readonly data?: PackageDetails;
  readonly error?: string;
  readonly id: string;
  readonly includePrerelease: boolean;
  readonly installed?: InstalledPackage;
  readonly loading: boolean;
  readonly projects: readonly ProjectSummary[];
  /** Why changes are unavailable, shown beside the disabled buttons; none when they are possible. */
  readonly readOnlyReason?: string;
  readonly selection: ReadonlySet<string>;
  readonly version?: string;
  /** Whether a change can be made now: trusted, a usable Go, and none already running. */
  readonly writable: boolean;
}

export interface DetailsActions {
  readonly back: () => void;
  readonly install: (projectUris: string[]) => void;
  readonly openFile: (uri: string, module?: string) => void;
  readonly selectProjects: (projectUris: string[], selected: boolean) => void;
  readonly selectVersion: (version: string) => void;
  readonly toggleAdvisories: () => void;
  readonly uninstall: (projectUris: string[]) => void;
}

export function renderDetails(model: DetailsModel, actions: DetailsActions): HTMLElement {
  const selected = model.data?.selected;
  const title = model.data?.id ?? model.installed?.id ?? model.id;
  const deprecated = model.data?.deprecated ?? model.installed?.deprecated;

  return el(
    'section',
    { attributes: { 'aria-label': `${title} details` }, className: 'details' },
    renderDetailsHeader({
      icon: packageIcon(undefined, PLACEHOLDER),
      onBack: actions.back,
      subtitle: selected?.version ?? '',
      title,
    }),
    model.error
      ? el('p', { attributes: { role: 'alert' }, className: 'notice error' }, model.error)
      : undefined,
    model.loading && !model.data
      ? el('div', { attributes: { 'aria-hidden': 'true' }, className: 'loading-row' })
      : undefined,
    deprecated
      ? el(
          'div',
          { attributes: { role: 'note' }, className: 'notice warning' },
          `Deprecated: ${deprecated}`,
        )
      : undefined,
    selected?.retracted
      ? el(
          'div',
          { attributes: { role: 'note' }, className: 'notice warning' },
          `${selected.version} is retracted by the module's author: Go does not choose it for an upgrade.`,
        )
      : undefined,
    renderAdvisories(model.installed, model, actions),
    model.installed?.retracted && model.installed.installs.some((install) => install.retracted)
      ? el(
          'div',
          { attributes: { role: 'note' }, className: 'notice warning' },
          model.installed.retracted,
        )
      : undefined,
    model.data ? renderVersionPicker(model, actions) : undefined,
    renderProjects(model, actions),
    selected ? renderMetadata(selected) : undefined,
  );
}

/**
 * The advisories that affect a version go.mod records, one entry each, with where. They are about
 * what go.mod pins, not the version chosen in the picker, so they stay while another is browsed.
 */
function renderAdvisories(
  installed: InstalledPackage | undefined,
  model: DetailsModel,
  actions: DetailsActions,
): HTMLElement | undefined {
  return renderInstalledAdvisories({
    installs: (installed?.installs ?? []).map((install) => ({
      projectName: install.projectName,
      version: install.baseline,
      vulnerabilities: install.vulnerabilities,
    })),
    key: 'advisories',
    noun: 'recorded',
    onToggle: actions.toggleAdvisories,
    open: model.advisoriesOpen,
  });
}

function renderVersionPicker(model: DetailsModel, actions: DetailsActions): HTMLElement {
  const inUse = new Set((model.installed?.installs ?? []).map((install) => install.baseline));
  const chosen = model.version ?? model.data?.selected?.version;
  const select = el('select', {
    attributes: { 'aria-label': 'Version' },
    key: 'details-version',
    onChange: (event) => actions.selectVersion((event.target as HTMLSelectElement).value),
  });

  for (const version of model.data?.versions ?? []) {
    const marks = [
      inUse.has(version.version) ? 'in go.mod' : undefined,
      version.pseudo ? 'pseudo-version' : undefined,
      version.retracted ? 'retracted' : undefined,
    ].filter((mark) => mark !== undefined);
    const option = el(
      'option',
      { attributes: { value: version.version } },
      marks.length > 0 ? `${version.version} (${marks.join(', ')})` : version.version,
    );
    option.selected = version.version === chosen;
    select.append(option);
  }

  return el('label', { className: 'version-picker' }, el('span', {}, 'Version'), select);
}

function renderProjects(model: DetailsModel, actions: DetailsActions): HTMLElement {
  const installsByProject = groupInstallsByProject(model.installed?.installs ?? []);

  return renderProjectChoices(
    {
      emptyMessage: 'No go.mod files were found.',
      projects: model.projects.map((project): ProjectChoice => {
        const installs = installsByProject.get(project.uri) ?? [];
        const reasons = distinct([
          ...installs.map((install) => install.changeBlockedReason),
          ...installs.map((install) =>
            install.removeBlockedReason === install.changeBlockedReason
              ? undefined
              : install.removeBlockedReason,
          ),
          ...installs.map((install) => install.note),
          ...(installs.length === 0 ? [project.changeBlockedReason] : []),
        ]);

        return {
          canInstall:
            installs.length === 0
              ? project.changeBlockedReason === undefined
              : installs.some((install) => !install.changeBlockedReason),
          canUninstall: installs.some((install) => !install.removeBlockedReason),
          installed: installs.length > 0,
          installedLabel: installs.length > 0 ? describeInstalls(installs) : undefined,
          name: project.name,
          onVersion: installsAreOn(installs, model.version),
          notes: [
            {
              open: {
                find: model.installed?.id,
                label: project.relativePath,
                uri: project.uri,
              },
              text: 'Required in ',
            },
            ...(project.workspace ? [{ text: `A member of ${project.workspace.name}.` }] : []),
            ...project.notes.map((text) => ({ text })),
            ...reasons.map((text) => ({ text })),
          ],
          relativePath: project.relativePath,
          uri: project.uri,
        };
      }),
      selection: model.selection,
      // A version the host would refuse is never sent, so Install waits for another.
      version: model.version && isValidVersion(model.version) ? model.version : undefined,
      writable: model.writable,
      ...(model.readOnlyReason ? { readOnlyReason: model.readOnlyReason } : {}),
    },
    {
      install: actions.install,
      openFile: actions.openFile,
      selectProjects: actions.selectProjects,
      uninstall: actions.uninstall,
    },
  );
}

/**
 * Whether go.mod already requires the module at `version` in a project, so installing it would
 * change nothing. A project that does not require it is never said to be there.
 */
function installsAreOn(installs: readonly PackageInstall[], version: string | undefined): boolean {
  return (
    version !== undefined &&
    installs.length > 0 &&
    installs.every((install) => install.baseline === version)
  );
}

/** Each requirement: the version go.mod records, and what is true of it besides. */
function describeInstalls(installs: readonly PackageInstall[]): string {
  return distinct(
    installs.map((install) => {
      const about = describeDeclaration(install);
      return about.length > 0 ? `${install.baseline} (${about.join(', ')})` : install.baseline;
    }),
  ).join(', ');
}

function renderMetadata(selected: PackageVersionDetails): HTMLElement {
  const rows: [string, string | undefined][] = [
    ['Version', selected.version],
    ['Published', selected.published],
    ['Needs Go', selected.goVersion],
  ];
  const list = el('dl', { className: 'metadata' });

  for (const [label, value] of rows) {
    if (value !== undefined) {
      list.append(el('dt', {}, label), el('dd', {}, value));
    }
  }

  return el(
    'section',
    { attributes: { 'aria-label': 'Module information' }, className: 'details-section' },
    list,
  );
}
