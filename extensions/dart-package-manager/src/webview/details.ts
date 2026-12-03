import { renderInstalledAdvisories } from '../../../../src/family/webview/advisories';
import { renderDetailsHeader } from '../../../../src/family/webview/detailsHeader';
import { el, link } from '../../../../src/family/webview/dom';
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
import { distinct, uncheckedText } from './checks';
import { describeDeclaration, PLACEHOLDER, shownVersion } from './lists';

export interface DetailsModel {
  /** Whether the advisories are showing; the app keeps it, because every state post draws again. */
  readonly advisoriesOpen: boolean;
  /** Whether the Install button's further choices are showing; the app keeps it. */
  readonly alternativesOpen: boolean;
  readonly data?: PackageDetails;
  readonly error?: string;
  readonly id: string;
  readonly includePrerelease: boolean;
  readonly installed?: InstalledPackage;
  readonly loading: boolean;
  readonly projects: readonly ProjectSummary[];
  /** Why the buttons are disabled when no change can be made now. */
  readonly readOnlyReason?: string;
  readonly selection: ReadonlySet<string>;
  readonly version?: string;
  readonly writable: boolean;
}

export interface DetailsActions {
  readonly back: () => void;
  /** `alternative` is `dev` for a dev dependency, for a project that does not declare it yet. */
  readonly install: (projectUris: string[], alternative?: string) => void;
  readonly openFile: (uri: string) => void;
  readonly selectProjects: (projectUris: string[], selected: boolean) => void;
  readonly selectVersion: (version: string) => void;
  readonly toggleAdvisories: () => void;
  readonly toggleAlternatives: () => void;
  readonly uninstall: (projectUris: string[]) => void;
}

/** The one further way to install: into `dev_dependencies`. */
export const DEV_ALTERNATIVE = 'dev';

export function renderDetails(model: DetailsModel, actions: DetailsActions): HTMLElement {
  const data = model.data;
  const selected = data?.selected;
  const title = data?.name ?? model.installed?.name ?? model.id;
  const discontinued = data?.discontinued ?? model.installed?.discontinued;

  return el(
    'section',
    { attributes: { 'aria-label': `${title} details` }, className: 'details' },
    renderDetailsHeader({
      icon: packageIcon(undefined, PLACEHOLDER),
      onBack: actions.back,
      subtitle: data ? `from ${data.repository}` : '',
      title,
    }),
    model.error
      ? el('p', { attributes: { role: 'alert' }, className: 'notice error' }, model.error)
      : undefined,
    model.loading && !data
      ? el('div', { attributes: { 'aria-hidden': 'true' }, className: 'loading-row' })
      : undefined,
    ...(data?.notes ?? []).map((text) => el('p', { className: 'notice' }, text)),
    renderAdvisories(model.installed, model, actions),
    discontinued
      ? el(
          'div',
          { attributes: { role: 'note' }, className: 'notice warning' },
          `${title} is discontinued by its publisher${discontinued.replacedBy ? `, who suggests ${discontinued.replacedBy} instead` : ''}.`,
        )
      : undefined,
    model.installed?.retracted && model.installed.installs.some((install) => install.retracted)
      ? el(
          'div',
          { attributes: { role: 'note' }, className: 'notice warning' },
          model.installed.retracted,
        )
      : undefined,
    selected?.retracted
      ? el(
          'div',
          { attributes: { role: 'note' }, className: 'notice warning' },
          `${selected.version} is retracted: its publisher has withdrawn it, and pub chooses it only for a lock that already holds it.`,
        )
      : undefined,
    data ? renderVersionPicker(model, actions) : undefined,
    renderProjects(model, actions),
    data && selected ? renderMetadata(data, selected) : undefined,
  );
}

/**
 * The advisories that affect a locked version, one entry each, with where. They are about what the
 * lock holds, not the version chosen in the picker, so they stay while another is browsed.
 */
function renderAdvisories(
  installed: InstalledPackage | undefined,
  model: DetailsModel,
  actions: DetailsActions,
): HTMLElement | undefined {
  return renderInstalledAdvisories({
    installs: (installed?.installs ?? []).map((install) => ({
      projectName: install.projectName,
      version: install.locked ?? install.constraint ?? install.source,
      vulnerabilities: install.vulnerabilities,
    })),
    key: 'advisories',
    noun: 'locked',
    onToggle: actions.toggleAdvisories,
    open: model.advisoriesOpen,
  });
}

function renderVersionPicker(model: DetailsModel, actions: DetailsActions): HTMLElement {
  const locked = new Set(
    (model.installed?.installs ?? []).flatMap((install) =>
      install.locked ? [install.locked] : [],
    ),
  );
  const chosen = model.version ?? model.data?.selected?.version;
  const versions = (model.data?.versions ?? []).filter(
    (version) =>
      model.includePrerelease ||
      !version.prerelease ||
      version.version === chosen ||
      locked.has(version.version),
  );
  const select = el('select', {
    attributes: { 'aria-label': 'Version' },
    key: 'details-version',
    onChange: (event) => actions.selectVersion((event.target as HTMLSelectElement).value),
  });

  for (const version of versions) {
    const marks = [
      locked.has(version.version) ? 'locked' : undefined,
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
      alternatives: [{ id: DEV_ALTERNATIVE, phrase: 'as a dev dependency' }],
      alternativesOpen: model.alternativesOpen,
      emptyMessage: 'No pubspec.yaml was found.',
      projects: model.projects.map((project): ProjectChoice => {
        const installs = installsByProject.get(project.uri) ?? [];
        const reasons = distinct([
          ...installs.flatMap((install) => install.notes),
          ...installs.map((install) => install.skippedReason),
          ...installs.map((install) => (install.updateVersion ? install.updateNote : undefined)),
          ...installs.map((install) => install.heldBack),
          // A skipped declaration's reason is already above, so only the other gaps are added.
          ...installs.map((install) =>
            install.skippedReason ? undefined : uncheckedText(install),
          ),
        ]);

        return {
          canInstall: true,
          canUninstall: installs.length > 0,
          installed: installs.length > 0,
          installedLabel: installs.length > 0 ? describeInstalls(installs) : undefined,
          name: project.name,
          notes: [
            { open: { label: project.relativePath, uri: project.uri }, text: 'Declared in ' },
            ...(project.workspace
              ? [{ text: `A member of the workspace ${project.workspace.name}.` }]
              : []),
            ...(project.flutter ? [{ text: 'A Flutter project.' }] : []),
            ...project.notes.map((text) => ({ text })),
            ...reasons.map((text) => ({ text })),
          ],
          onVersion: installsAreOn(installs, model.version),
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
    actions,
  );
}

/** Whether every declaration in a project is locked at `version`; with no lock, never. */
function installsAreOn(installs: readonly PackageInstall[], version: string | undefined): boolean {
  return (
    version !== undefined &&
    installs.length > 0 &&
    installs.every((install) => install.locked !== undefined && install.locked === version)
  );
}

/** Each declaration: its constraint and the version the lock holds for it, and what else it is. */
function describeInstalls(installs: readonly PackageInstall[]): string {
  return distinct(
    installs.map((install) => {
      const version =
        install.constraint && install.locked && install.constraint !== install.locked
          ? `${install.constraint} → ${install.locked}`
          : shownVersion(install);
      const about = describeDeclaration(install);

      return about.length > 0 ? `${version} (${about.join(', ')})` : version;
    }),
  ).join(', ');
}

function renderMetadata(data: PackageDetails, selected: PackageVersionDetails): HTMLElement {
  const score = data.score;
  const rows: [string, Node | string | undefined][] = [
    ['Version', selected.version],
    ['Dart SDK', selected.sdk],
    ['Flutter', selected.flutter],
    ['Published', selected.published?.slice(0, 10)],
    [
      'Points',
      score?.grantedPoints !== undefined && score.maxPoints !== undefined
        ? `${String(score.grantedPoints)} of ${String(score.maxPoints)}`
        : undefined,
    ],
    ['Likes', score?.likes?.toLocaleString()],
    ['Downloads (30 days)', score?.downloads30Days?.toLocaleString()],
    ['Tags', score && score.tags.length > 0 ? score.tags.join(', ') : undefined],
    ...data.links.map((entry): [string, Node | string | undefined] => [
      entry.label,
      link(entry.url, entry.url),
    ]),
  ];
  const list = el('dl', { className: 'metadata' });

  for (const [label, value] of rows) {
    if (value !== undefined) {
      list.append(el('dt', {}, label), el('dd', {}, value));
    }
  }

  return el(
    'section',
    { attributes: { 'aria-label': 'Package information' }, className: 'details-section' },
    data.description ? el('p', { className: 'description' }, data.description) : undefined,
    list,
  );
}
