import { el, link } from '../../../../src/family/webview/dom';
import {
  renderInstalledAdvisories,
  renderVersionAdvisories,
} from '../../../../src/family/webview/advisories';
import { renderDetailsHeader } from '../../../../src/family/webview/detailsHeader';
import { severityLabel } from '../../../../src/family/webview/format';
import { badge, packageIcon } from '../../../../src/family/webview/packageRow';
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

export interface DetailsModel {
  /** Whether the Install button's further choices are showing; the app keeps it. */
  readonly alternativesOpen: boolean;
  /** Whether the installed versions' advisories are showing; the app keeps it, as every state post draws again. */
  readonly advisoriesOpen: boolean;
  /** The same for the advisories of the version chosen in the picker. */
  readonly versionAdvisoriesOpen: boolean;
  readonly data?: PackageDetails;
  readonly error?: string;
  readonly id: string;
  readonly includePrerelease: boolean;
  readonly installed?: InstalledPackage;
  readonly loading: boolean;
  readonly projects: readonly ProjectSummary[];
  readonly selection: ReadonlySet<string>;
  readonly version?: string;
  readonly writable: boolean;
}

export interface DetailsActions {
  readonly back: () => void;
  readonly toggleAdvisories: () => void;
  readonly toggleVersionAdvisories: () => void;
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
      icon: packageIcon(undefined, 'JS'),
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
    renderInstalledAdvisories({
      installs: (model.installed?.installs ?? []).map((install) => ({
        projectName: install.projectName,
        version: install.baseline ?? install.range,
        vulnerabilities: install.vulnerabilities,
      })),
      key: 'advisories',
      noun: 'installed',
      onToggle: actions.toggleAdvisories,
      open: model.advisoriesOpen,
    }),
    selected ? renderAdvisories(selected, model, actions) : undefined,
    model.data ? renderVersionPicker(model, actions) : undefined,
    renderProjects(model, actions),
    selected ? renderMetadata(selected) : undefined,
    selected ? renderDependencies(selected) : undefined,
  );
}

function renderAdvisories(
  selected: PackageVersionDetails,
  model: DetailsModel,
  actions: DetailsActions,
): HTMLElement {
  const container = el('div', { className: 'advisories' });

  if (selected.deprecated) {
    container.append(
      el(
        'div',
        { attributes: { role: 'note' }, className: 'notice warning' },
        el('strong', {}, 'Deprecated: '),
        selected.deprecated,
      ),
    );
  }

  // The installed versions' own warning is above; this one is for a version that is not installed.
  const installedVersions = new Set(
    (model.installed?.installs ?? [])
      .filter((install) => install.vulnerabilities.length > 0)
      .map((install) => install.baseline ?? install.range),
  );
  const warning = installedVersions.has(selected.version)
    ? undefined
    : renderVersionAdvisories({
        items: selected.vulnerabilities.map((vulnerability) =>
          el(
            'li',
            {},
            badge(severityLabel(vulnerability.severity), `vulnerable ${vulnerability.severity}`),
            ' ',
            link(vulnerability.title ?? 'Advisory', vulnerability.advisoryUrl),
          ),
        ),
        key: 'advisories-version',
        onToggle: actions.toggleVersionAdvisories,
        open: model.versionAdvisoriesOpen,
        severities: selected.vulnerabilities.map((vulnerability) => vulnerability.severity),
        version: selected.version,
      });

  if (warning) {
    container.append(warning);
  }

  return container;
}

function renderVersionPicker(model: DetailsModel, actions: DetailsActions): HTMLElement {
  const declared = new Set(model.installed?.installs.map((install) => install.baseline));
  const versions = (model.data?.versions ?? []).filter(
    (version) =>
      model.includePrerelease ||
      !version.prerelease ||
      version.version === model.version ||
      declared.has(version.version),
  );
  const select = el('select', {
    attributes: { 'aria-label': 'Version' },
    key: 'details-version',
    onChange: (event) => actions.selectVersion((event.target as HTMLSelectElement).value),
  });

  for (const version of versions) {
    const notes = [
      ...version.tags,
      declared.has(version.version) ? 'installed' : undefined,
      version.deprecated ? 'deprecated' : undefined,
      version.needsVsCode ? `needs VS Code ${version.needsVsCode}` : undefined,
    ].filter(Boolean);
    const option = el(
      'option',
      { attributes: { value: version.version } },
      notes.length > 0 ? `${version.version} (${notes.join(', ')})` : version.version,
    );
    option.selected = version.version === model.version;
    select.append(option);
  }

  const chosen = versions.find((version) => version.version === model.version);
  const limit = model.data?.engineLimit;
  const picker = el('label', { className: 'version-picker' }, el('span', {}, 'Version'), select);

  // An option's own text is easy to miss once the list is closed, so a chosen version that needs a
  // later VS Code than a project allows is said under the picker too. It stays choosable.
  return chosen?.needsVsCode && limit
    ? el(
        'div',
        {},
        picker,
        el(
          'p',
          { attributes: { role: 'note' }, className: 'notice warning' },
          `${chosen.version} needs VS Code ${chosen.needsVsCode}; engines.vscode in ${limit.project} allows ${limit.allows}.`,
        ),
      )
    : picker;
}

function renderProjects(model: DetailsModel, actions: DetailsActions): HTMLElement {
  const installsByProject = groupInstallsByProject(model.installed?.installs ?? []);

  return renderProjectChoices(
    {
      // The ids are the sections the install message can carry (`InstallSection`).
      alternatives: [
        { id: 'development', phrase: 'as a dev dependency' },
        { id: 'optional', phrase: 'as an optional dependency' },
      ],
      alternativesOpen: model.alternativesOpen,
      emptyMessage: 'No package.json files were found.',
      projects: model.projects.map((project): ProjectChoice => {
        const installs = installsByProject.get(project.uri) ?? [];
        // Why the package was not checked for vulnerabilities is also the row's "?" mark, which says
        // it on hover only; here it is text, in each project that declares the package.
        const reasons = [
          ...new Set([
            project.writeBlockedReason,
            ...installs.map((install) => install.updateBlockedReason),
            ...installs.map((install) => install.updateCapNote),
            ...(installs.length > 0 ? [model.installed?.vulnerabilityCheckGap] : []),
          ]),
        ].filter((reason): reason is string => reason !== undefined);

        return {
          canInstall:
            !project.writeBlockedReason && !installs.some((install) => install.updateBlockedReason),
          canUninstall:
            installs.length > 0 && !installs.some((install) => install.removeBlockedReason),
          installed: installs.length > 0,
          installedLabel: installs.length > 0 ? describeInstalls(installs) : undefined,
          name: project.name,
          // The lockfile's version is what is installed; a range floor is only a guess at it, so
          // only a range that names the version outright counts besides.
          onVersion:
            model.version !== undefined &&
            installs.length > 0 &&
            installs.every((install) =>
              install.baselineSource !== 'range'
                ? install.baseline === model.version
                : install.range === model.version,
            ),
          notes: [
            {
              open: { label: `Open ${project.relativePath}`, uri: project.uri },
              text: `Managed with ${project.manager}${project.managerSource === 'default' ? ' (assumed: no lockfile or packageManager field)' : ''}. `,
            },
            ...reasons.map((reason) => ({ text: reason })),
          ],
          relativePath: project.relativePath,
          uri: project.uri,
        };
      }),
      selection: model.selection,
      version: model.version,
      writable: model.writable,
    },
    actions,
  );
}

function renderMetadata(selected: PackageVersionDetails): HTMLElement {
  const rows: [string, Node | string | undefined][] = [
    ['Version', selected.version],
    ['Maintainers', selected.maintainers.length > 0 ? selected.maintainers.join(', ') : undefined],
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
          ...selected.dependencies.map((dependency) =>
            el('li', {}, `${dependency.name} (${dependency.range})`),
          ),
        ),
  );
}

/** Each distinct declared range, with the version a lockfile actually installed when that differs. */
function describeInstalls(installs: readonly PackageInstall[]): string {
  const parts = installs.map((install) =>
    install.baselineSource !== 'range' && install.baseline !== install.range
      ? `${install.range} → ${install.baseline}`
      : install.range,
  );
  return [...new Set(parts)].join(', ');
}
