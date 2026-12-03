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
import { describeDeclaration, PLACEHOLDER } from './lists';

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
  /** `alternative` is `development` or `build`, for a project that does not declare the crate yet. */
  readonly install: (projectUris: string[], alternative?: string) => void;
  readonly openFile: (uri: string, find?: string) => void;
  readonly selectProjects: (projectUris: string[], selected: boolean) => void;
  readonly selectVersion: (version: string) => void;
  readonly toggleAdvisories: () => void;
  readonly toggleAlternatives: () => void;
  readonly uninstall: (projectUris: string[]) => void;
}

export function renderDetails(model: DetailsModel, actions: DetailsActions): HTMLElement {
  const selected = model.data?.selected;
  const title = model.data?.id ?? model.installed?.id ?? model.id;

  return el(
    'section',
    { attributes: { 'aria-label': `${title} details` }, className: 'details' },
    renderDetailsHeader({
      icon: packageIcon(undefined, PLACEHOLDER),
      onBack: actions.back,
      subtitle: selected?.license ?? '',
      title,
    }),
    model.error
      ? el('p', { attributes: { role: 'alert' }, className: 'notice error' }, model.error)
      : undefined,
    model.loading && !model.data
      ? el('div', { attributes: { 'aria-hidden': 'true' }, className: 'loading-row' })
      : undefined,
    renderAdvisories(model.installed, model, actions),
    renderInformational(model.installed),
    renderIgnored(model.installed),
    model.installed?.yanked && model.installed.installs.some((install) => install.yanked)
      ? el(
          'div',
          { attributes: { role: 'note' }, className: 'notice warning' },
          model.installed.yanked,
        )
      : undefined,
    selected?.yanked
      ? el(
          'div',
          { attributes: { role: 'note' }, className: 'notice warning' },
          `${selected.version} is yanked: crates.io has withdrawn it, and Cargo does not choose it for a new lock.`,
        )
      : undefined,
    model.data ? renderVersionPicker(model, actions) : undefined,
    renderProjects(model, actions),
    model.data && selected ? renderMetadata(model.data, selected) : undefined,
    selected ? renderFeatures(selected) : undefined,
    selected ? renderDependencies(selected) : undefined,
  );
}

/**
 * The advisories that affect a locked version, one entry each, with where. They are about what
 * Cargo.lock pins, not the version chosen in the picker, so they stay while another is browsed.
 */
function renderAdvisories(
  installed: InstalledPackage | undefined,
  model: DetailsModel,
  actions: DetailsActions,
): HTMLElement | undefined {
  return renderInstalledAdvisories({
    installs: (installed?.installs ?? []).map((install) => ({
      projectName: install.projectName,
      version: install.baseline ?? install.requirement ?? install.source,
      vulnerabilities: install.vulnerabilities,
    })),
    key: 'advisories',
    noun: 'locked',
    onToggle: actions.toggleAdvisories,
    open: model.advisoriesOpen,
  });
}

/** What RustSec says about a crate that is not a vulnerability: shown in words, never counted. */
function renderInformational(installed: InstalledPackage | undefined): HTMLElement | undefined {
  return installed?.informational
    ? el(
        'div',
        { attributes: { role: 'note' }, className: 'notice warning' },
        installed.informational,
      )
    : undefined;
}

/** Advisories an `audit.toml` ignores: said in words, with the file, and not counted. */
function renderIgnored(installed: InstalledPackage | undefined): HTMLElement | undefined {
  return installed?.ignoredNotice
    ? el('div', { attributes: { role: 'note' }, className: 'notice' }, installed.ignoredNotice)
    : undefined;
}

function renderVersionPicker(model: DetailsModel, actions: DetailsActions): HTMLElement {
  const locked = new Set(
    (model.installed?.installs ?? []).flatMap((install) =>
      install.baseline ? [install.baseline] : [],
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
      version.yanked ? 'yanked' : undefined,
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
      alternatives: [
        { id: 'development', phrase: 'as a dev dependency' },
        { id: 'build', phrase: 'as a build dependency' },
      ],
      alternativesOpen: model.alternativesOpen,
      emptyMessage: 'No Cargo.toml files were found.',
      projects: model.projects.map((project): ProjectChoice => {
        const installs = installsByProject.get(project.uri) ?? [];
        const reasons = distinct([
          project.changeBlockedReason,
          ...installs.map((install) => install.requirementBlockedReason),
          ...installs.map((install) => install.removeBlockedReason),
          ...installs.map((install) => install.note),
          ...installs.map((install) => (install.updateVersion ? install.updateNote : undefined)),
          ...installs.map((install) => install.heldBack),
          ...installs.map(uncheckedText),
          ...(model.installed?.lookup === 'skipped' && installs.length > 0
            ? [model.installed.lookupMessage]
            : []),
        ]);

        return {
          canInstall:
            project.changeBlockedReason === undefined &&
            (installs.length === 0 ||
              installs.some((install) => !install.requirementBlockedReason)),
          canUninstall:
            project.changeBlockedReason === undefined &&
            installs.some((install) => !install.removeBlockedReason),
          installed: installs.length > 0,
          installedLabel: installs.length > 0 ? describeInstalls(installs) : undefined,
          name: project.name,
          onVersion: installsAreOn(installs, model.version),
          notes: [
            { open: { label: project.relativePath, uri: project.uri }, text: 'Declared in ' },
            ...(project.workspace ? [{ text: `A member of ${project.workspace.name}.` }] : []),
            ...project.notes.map((text) => ({ text })),
            ...reasons.map((text) => ({ text })),
            ...rootEntries(installs, model.projects),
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
    actions,
  );
}

/**
 * Whether Cargo.lock already has every declaration of the crate in a project on `version`. A project
 * with no lock has nothing to compare, so it is never said to be there.
 */
function installsAreOn(installs: readonly PackageInstall[], version: string | undefined): boolean {
  return (
    version !== undefined &&
    installs.length > 0 &&
    installs.every((install) => install.baseline !== undefined && install.baseline === version)
  );
}

/**
 * For a dependency inherited from the workspace, a link to its entry in the root's
 * `[workspace.dependencies]`, which is where its requirement lives and is changed.
 */
function rootEntries(
  installs: readonly PackageInstall[],
  projects: readonly ProjectSummary[],
): { readonly open: { find: string; label: string; uri: string }; readonly text: string }[] {
  return distinct(
    installs.filter((install) => install.inherited).map((install) => install.key),
  ).flatMap((key) => {
    const root = installs
      .map((install) => projects.find((project) => project.uri === install.projectUri)?.workspace)
      .find((workspace) => workspace !== undefined);
    const file = projects.find((project) => project.uri === root?.uri);

    return root && file
      ? [
          {
            open: { find: key, label: file.relativePath, uri: root.uri },
            text: `${key} is declared for the workspace in `,
          },
        ]
      : [];
  });
}

/** Each declaration: its requirement and what Cargo.lock locked for it, and what kind it is. */
function describeInstalls(installs: readonly PackageInstall[]): string {
  return distinct(
    installs.map((install) => {
      const version =
        install.requirement && install.baseline
          ? `${install.requirement} → ${install.baseline}`
          : (install.baseline ?? install.requirement ?? install.source);
      const about = describeDeclaration(install);

      return about.length > 0 ? `${version} (${about.join(', ')})` : version;
    }),
  ).join(', ');
}

function renderMetadata(data: PackageDetails, selected: PackageVersionDetails): HTMLElement {
  const rows: [string, Node | string | undefined][] = [
    ['Version', selected.version],
    ['License', selected.license],
    ['Rust version', selected.rustVersion],
    ['Repository', data.repository ? link(data.repository, data.repository) : undefined],
    [
      'Documentation',
      data.documentation ? link(data.documentation, data.documentation) : undefined,
    ],
    ['Homepage', data.homepage ? link(data.homepage, data.homepage) : undefined],
  ];
  const list = el('dl', { className: 'metadata' });

  for (const [label, value] of rows) {
    if (value !== undefined) {
      list.append(el('dt', {}, label), el('dd', {}, value));
    }
  }

  return el(
    'section',
    { attributes: { 'aria-label': 'Crate information' }, className: 'details-section' },
    data.description ? el('p', { className: 'description' }, data.description) : undefined,
    list,
  );
}

/** Read-only: a feature is not a package, and choosing them comes later if at all. */
function renderFeatures(selected: PackageVersionDetails): HTMLElement {
  return el(
    'section',
    { attributes: { 'aria-label': 'Features' }, className: 'details-section' },
    el('h3', {}, 'Features'),
    selected.features.length === 0
      ? el('p', { className: 'notice' }, 'No features.')
      : el('p', {}, selected.features.join(', ')),
  );
}

function renderDependencies(selected: PackageVersionDetails): HTMLElement {
  return el(
    'section',
    { attributes: { 'aria-label': 'Dependencies' }, className: 'details-section' },
    el('h3', {}, 'Dependencies'),
    selected.dependencies.length === 0
      ? el('p', { className: 'notice' }, 'No dependencies.')
      : el(
          'ul',
          { className: 'dependency-list' },
          ...selected.dependencies.map((dependency) => {
            const about = [
              dependency.kind === 'development'
                ? 'dev'
                : dependency.kind === 'build'
                  ? 'build'
                  : undefined,
              dependency.optional ? 'optional' : undefined,
              dependency.target,
            ].filter((part) => part !== undefined);

            return el(
              'li',
              {},
              `${dependency.name} (${dependency.requirement})${about.length > 0 ? `, ${about.join(', ')}` : ''}`,
            );
          }),
        ),
  );
}
