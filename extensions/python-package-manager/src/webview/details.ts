import { renderInstalledAdvisories } from '../../../../src/family/webview/advisories';
import { renderDetailsHeader } from '../../../../src/family/webview/detailsHeader';
import { el, link } from '../../../../src/family/webview/dom';
import { packageIcon } from '../../../../src/family/webview/packageRow';
import type {
  InstallAlternative,
  ProjectChoice,
} from '../../../../src/family/webview/projectChoices';
import {
  groupInstallsByProject,
  renderProjectChoices,
} from '../../../../src/family/webview/projectChoices';
import type { InstallSection } from '../shared/messages';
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
  /** `alternative` names a group or an extra, for a project that does not declare the package yet. */
  readonly install: (projectUris: string[], alternative?: string) => void;
  readonly openFile: (uri: string, find?: string) => void;
  readonly selectProjects: (projectUris: string[], selected: boolean) => void;
  readonly selectVersion: (version: string) => void;
  readonly toggleAdvisories: () => void;
  readonly toggleAlternatives: () => void;
  readonly uninstall: (projectUris: string[]) => void;
}

/** More choices than a menu can hold are not offered; the rest are made in the file. */
const MAX_ALTERNATIVES = 12;

/** How an alternative is named in a message: `group:dev`, `optional:speed`. */
export function alternativeId(section: InstallSection): string {
  return `${section.kind}:${section.name}`;
}

/** The group or extra an alternative's id names, or undefined for text that is not one. */
export function sectionOfAlternative(id: string | undefined): InstallSection | undefined {
  const separator = id?.indexOf(':') ?? -1;
  const kind = id?.slice(0, separator);

  return id !== undefined && separator > 0 && (kind === 'group' || kind === 'optional')
    ? { kind, name: id.slice(separator + 1) }
    : undefined;
}

/**
 * The further ways to install: into each group and extra a project the view can change already
 * defines, and no other, since a new table is the user's to name. The host decides again, per
 * project, whether it has it.
 */
export function installAlternatives(projects: readonly ProjectSummary[]): InstallAlternative[] {
  const sections = new Map<string, InstallSection>();

  for (const project of projects) {
    if (project.tool === undefined) {
      continue;
    }

    for (const section of project.sections) {
      if (section.kind !== 'runtime' && section.name !== undefined) {
        const named: InstallSection = { kind: section.kind, name: section.name };

        sections.set(alternativeId(named), named);
      }
    }
  }

  return [...sections.entries()].slice(0, MAX_ALTERNATIVES).map(([id, section]) => ({
    id,
    phrase:
      section.kind === 'group' ? `in the group ${section.name}` : `in the extra ${section.name}`,
  }));
}

export function renderDetails(model: DetailsModel, actions: DetailsActions): HTMLElement {
  const selected = model.data?.selected;
  const title = model.data?.name ?? model.installed?.name ?? model.id;

  return el(
    'section',
    { attributes: { 'aria-label': `${title} details` }, className: 'details' },
    renderDetailsHeader({
      icon: packageIcon(undefined, PLACEHOLDER),
      onBack: actions.back,
      subtitle: model.data?.license ?? '',
      title,
    }),
    model.error
      ? el('p', { attributes: { role: 'alert' }, className: 'notice error' }, model.error)
      : undefined,
    model.loading && !model.data
      ? el('div', { attributes: { 'aria-hidden': 'true' }, className: 'loading-row' })
      : undefined,
    renderAdvisories(model.installed, model, actions),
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
          `${selected.version} is yanked: the index has withdrawn it${selected.yankedReason ? ` (${selected.yankedReason})` : ''}, and a tool chooses it only when a requirement pins it exactly.`,
        )
      : undefined,
    model.data ? renderVersionPicker(model, actions) : undefined,
    renderProjects(model, actions),
    model.data && selected ? renderMetadata(model.data, selected) : undefined,
  );
}

/**
 * The advisories that affect a baseline version, one entry each, with where. They are about what
 * the lock pins, not the version chosen in the picker, so they stay while another is browsed.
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
      locked.has(version.version) ? 'in use' : undefined,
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
      alternatives: installAlternatives(model.projects),
      alternativesOpen: model.alternativesOpen,
      emptyMessage: 'No pyproject.toml or requirements files were found.',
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
        const find = installs.find((install) => install.line !== undefined);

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
          notes: [
            {
              open: {
                label: project.relativePath,
                uri: project.uri,
                ...(find && model.installed ? { find: model.installed.name } : {}),
              },
              text: 'Declared in ',
            },
            ...(project.workspace ? [{ text: `A member of ${project.workspace.name}.` }] : []),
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

/**
 * Whether every declaration of the package in a project is already on `version`. A declaration with
 * no baseline has nothing to compare, so its project is never said to be there.
 */
function installsAreOn(installs: readonly PackageInstall[], version: string | undefined): boolean {
  return (
    version !== undefined &&
    installs.length > 0 &&
    installs.every((install) => install.baseline !== undefined && install.baseline === version)
  );
}

/** Each declaration: its requirement and the version the lock holds for it, and where it is. */
function describeInstalls(installs: readonly PackageInstall[]): string {
  return distinct(
    installs.map((install) => {
      const version =
        install.requirement && install.baseline && install.requirement !== `==${install.baseline}`
          ? `${install.requirement} → ${install.baseline}`
          : (install.baseline ??
            install.requirement ??
            (install.source === 'local' ? 'local' : 'any version'));
      const about = describeDeclaration(install);

      return about.length > 0 ? `${version} (${about.join(', ')})` : version;
    }),
  ).join(', ');
}

function renderMetadata(data: PackageDetails, selected: PackageVersionDetails): HTMLElement {
  const rows: [string, Node | string | undefined][] = [
    ['Version', selected.version],
    ['License', data.license],
    ['Requires Python', selected.requiresPython],
    ['Published', selected.published?.slice(0, 10)],
    ['Wheel', selected.wheel ? undefined : 'None: this version has only a source distribution.'],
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
