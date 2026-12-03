import { el, link } from '../../../../src/family/webview/dom';
import { renderInstalledAdvisories } from '../../../../src/family/webview/advisories';
import { renderDetailsHeader } from '../../../../src/family/webview/detailsHeader';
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
import { distinct, issueText, uncheckedText } from './checks';

export interface DetailsModel {
  /** Whether the note about the projects is showing; the app keeps it. */
  readonly aboutOpen: boolean;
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
  /** Why no project can be changed now, shown beside the buttons that are disabled for it. */
  readonly readOnlyReason?: string;
  readonly selection: ReadonlySet<string>;
  readonly version?: string;
  readonly writable: boolean;
}

export interface DetailsActions {
  readonly back: () => void;
  readonly toggleAbout: () => void;
  readonly toggleAdvisories: () => void;
  readonly install: (projectUris: string[], alternative?: string) => void;
  readonly openFile: (uri: string) => void;
  readonly selectProjects: (projectUris: string[], selected: boolean) => void;
  readonly selectVersion: (version: string) => void;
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
      icon: packageIcon(undefined, 'C'),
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
    selected?.abandoned
      ? el('div', { attributes: { role: 'note' }, className: 'notice warning' }, selected.abandoned)
      : undefined,
    model.version && !isValidVersion(model.version)
      ? el(
          'p',
          { attributes: { role: 'note' }, className: 'notice warning' },
          `Version ${model.version} cannot be passed to Composer from here.`,
        )
      : undefined,
    renderAdvisories(model.installed, model, actions),
    model.data ? renderVersionPicker(model, actions) : undefined,
    renderProjects(model, actions),
    selected ? renderMetadata(selected) : undefined,
    selected ? renderRequirements(selected) : undefined,
  );
}

/**
 * The advisories that affect a locked version, one entry each, with where. They are about what
 * composer.lock pins, not the version chosen in the picker, so they stay while another is browsed.
 */
function renderAdvisories(
  installed: InstalledPackage | undefined,
  model: DetailsModel,
  actions: DetailsActions,
): HTMLElement | undefined {
  return renderInstalledAdvisories({
    installs: (installed?.installs ?? []).map((install) => ({
      projectName: install.projectName,
      version: install.baseline ?? install.constraint,
      vulnerabilities: install.vulnerabilities,
    })),
    key: 'advisories',
    noun: 'locked',
    onToggle: actions.toggleAdvisories,
    open: model.advisoriesOpen,
  });
}

const withoutPrefix = (version: string): string => version.replace(/^v/iu, '');

function renderVersionPicker(model: DetailsModel, actions: DetailsActions): HTMLElement {
  const locked = new Set(
    (model.installed?.installs ?? []).flatMap((install) =>
      install.locked ? [withoutPrefix(install.locked)] : [],
    ),
  );
  const versions = (model.data?.versions ?? []).filter(
    (version) =>
      model.includePrerelease ||
      !version.prerelease ||
      version.version === model.version ||
      locked.has(withoutPrefix(version.version)),
  );
  const select = el('select', {
    attributes: { 'aria-label': 'Version' },
    key: 'details-version',
    onChange: (event) => actions.selectVersion((event.target as HTMLSelectElement).value),
  });

  for (const version of versions) {
    const installed = locked.has(withoutPrefix(version.version));
    const option = el(
      'option',
      { attributes: { value: version.version } },
      installed ? `${version.version} (installed)` : version.version,
    );
    option.selected = version.version === (model.version ?? model.data?.selected?.version);
    select.append(option);
  }

  return el('label', { className: 'version-picker' }, el('span', {}, 'Version'), select);
}

function renderProjects(model: DetailsModel, actions: DetailsActions): HTMLElement {
  const installsByProject = groupInstallsByProject(model.installed?.installs ?? []);

  return renderProjectChoices(
    {
      about: {
        lines: model.projects.flatMap((project) =>
          project.about.map((line) =>
            model.projects.length > 1 ? `${project.name}: ${line}` : line,
          ),
        ),
        onToggle: actions.toggleAbout,
        open: model.aboutOpen,
      },
      alternatives: [{ id: 'development', phrase: 'as a dev dependency' }],
      alternativesOpen: model.alternativesOpen,
      emptyMessage: 'No composer.json files were found.',
      projects: model.projects.map((project): ProjectChoice => {
        const installs = installsByProject.get(project.uri) ?? [];
        const blocked = installs.some((install) => install.changeBlockedReason);
        const reasons = distinct(
          installs.flatMap((install) => [
            install.changeBlockedReason,
            issueText(install),
            uncheckedText(install),
            install.updateVersion ? install.updateNote : undefined,
          ]),
        );

        return {
          canInstall: !blocked,
          canUninstall: installs.length > 0 && !blocked,
          installed: installs.length > 0,
          installedLabel: installs.length > 0 ? describeInstalls(installs) : undefined,
          name: project.name,
          onVersion: installsAreOn(installs, model.version),
          notes: [
            { open: { label: project.relativePath, uri: project.uri }, text: 'Declared in ' },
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
    actions,
  );
}

/**
 * Whether composer.lock already has every declaration of the package in a project on `version`. A
 * project with no lock has nothing to compare, so it is never said to be there.
 */
function installsAreOn(installs: readonly PackageInstall[], version: string | undefined): boolean {
  return (
    version !== undefined &&
    installs.length > 0 &&
    installs.every(
      (install) =>
        install.locked !== undefined && withoutPrefix(install.locked) === withoutPrefix(version),
    )
  );
}

function renderMetadata(selected: PackageVersionDetails): HTMLElement {
  const rows: [string, Node | string | undefined][] = [
    ['Version', selected.version],
    ['License', selected.license],
    ['Homepage', selected.homepage ? link(selected.homepage, selected.homepage) : undefined],
    ['Keywords', selected.keywords.length > 0 ? selected.keywords.join(', ') : undefined],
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
    selected.description ? el('p', { className: 'description' }, selected.description) : undefined,
    list,
  );
}

function renderRequirements(selected: PackageVersionDetails): HTMLElement {
  return el(
    'section',
    { attributes: { 'aria-label': 'Requirements' }, className: 'details-section' },
    el('h3', {}, 'Requirements'),
    selected.requirements.length === 0
      ? el('p', { className: 'notice' }, 'No requirements.')
      : el(
          'ul',
          { className: 'dependency-list' },
          ...selected.requirements.map((requirement) =>
            el('li', {}, `${requirement.name} (${requirement.constraint})`),
          ),
        ),
  );
}

/** Each distinct constraint, with the version composer.lock installed when that differs. */
function describeInstalls(installs: readonly PackageInstall[]): string {
  const parts = installs.map((install) =>
    install.locked && install.locked !== install.constraint
      ? `${install.constraint} → ${install.locked}`
      : install.constraint,
  );

  return [...new Set(parts)].join(', ');
}
