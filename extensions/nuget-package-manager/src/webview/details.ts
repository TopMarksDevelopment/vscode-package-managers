import type {
  InstalledPackage,
  PackageDetails,
  PackageInstall,
  PackageVersionDetails,
  ProjectSummary,
} from '../shared/model';
import { button, el, link } from '../../../../src/family/webview/dom';
import {
  renderInstalledAdvisories,
  renderVersionAdvisories,
} from '../../../../src/family/webview/advisories';
import { renderDetailsHeader } from '../../../../src/family/webview/detailsHeader';
import { formatDate, formatDownloads, severityLabel } from '../../../../src/family/webview/format';
import { badge, packageIcon, verifiedMark } from '../../../../src/family/webview/packageRow';
import type { ProjectChoice } from '../../../../src/family/webview/projectChoices';
import {
  groupInstallsByProject,
  renderProjectChoices,
} from '../../../../src/family/webview/projectChoices';

export interface DetailsModel {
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
  readonly iconFor: (key: string | undefined) => string | undefined;
  readonly install: (projectUris: string[]) => void;
  readonly openFile: (uri: string) => void;
  readonly openPackage: (id: string) => void;
  readonly selectProjects: (projectUris: string[], selected: boolean) => void;
  readonly selectVersion: (version: string) => void;
  readonly uninstall: (projectUris: string[]) => void;
}

export function renderDetails(model: DetailsModel, actions: DetailsActions): HTMLElement {
  const selected = model.data?.selected;
  const title = model.data?.id ?? model.installed?.id ?? model.id;

  return el(
    'section',
    { attributes: { 'aria-label': `${title} details` }, className: 'details' },
    renderDetailsHeader({
      icon: packageIcon(actions.iconFor(selected?.iconKey ?? model.installed?.iconKey), 'Nu'),
      onBack: actions.back,
      subtitle: [selected?.title, selected ? `from ${selected.feedName}` : undefined]
        .filter(Boolean)
        .join(' · '),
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
        version: install.reference.version ?? 'unknown',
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

  if (selected.deprecation) {
    const alternate = selected.deprecation.alternatePackage;
    container.append(
      el(
        'div',
        { attributes: { role: 'note' }, className: 'notice warning' },
        el('strong', {}, `Deprecated: ${selected.deprecation.reasons.join(', ')}. `),
        selected.deprecation.message ?? '',
        alternate
          ? el(
              'div',
              {},
              'Alternative: ',
              button(
                alternate.range ? `${alternate.id} (${alternate.range})` : alternate.id,
                () => actions.openPackage(alternate.id),
                {
                  className: 'inline-link',
                  key: `alternate:${alternate.id}`,
                },
              ),
            )
          : undefined,
      ),
    );
  }

  if (!selected.reportsAdvisories) {
    container.append(
      el(
        'p',
        { className: 'notice' },
        `${selected.feedName} does not report deprecation or vulnerability data.`,
      ),
    );
  } else {
    // The installed versions' own warning is above; this one is for a version that is not installed.
    const installedVersions = new Set(
      (model.installed?.installs ?? [])
        .filter((install) => install.vulnerabilities.length > 0)
        .map((install) => install.reference.version),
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
              link('Advisory', vulnerability.advisoryUrl),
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
  }

  return container;
}

function renderVersionPicker(model: DetailsModel, actions: DetailsActions): HTMLElement {
  const installedVersions = new Set(model.installed?.versions ?? []);
  const versions = (model.data?.versions ?? []).filter(
    (version) =>
      model.includePrerelease ||
      !version.prerelease ||
      version.version === model.version ||
      installedVersions.has(version.version),
  );
  const select = el('select', {
    attributes: { 'aria-label': 'Version' },
    key: 'details-version',
    onChange: (event) => actions.selectVersion((event.target as HTMLSelectElement).value),
  });

  if (model.version && !versions.some((version) => version.version === model.version)) {
    const option = el(
      'option',
      { attributes: { value: model.version } },
      `${model.version} (not listed by any source)`,
    );
    option.selected = true;
    select.append(option);
  }

  for (const version of versions) {
    const notes = [
      installedVersions.has(version.version) ? 'installed' : undefined,
      version.deprecated ? 'deprecated' : undefined,
      version.vulnerable ? 'vulnerable' : undefined,
    ].filter(Boolean);
    const option = el(
      'option',
      { attributes: { value: version.version } },
      notes.length > 0 ? `${version.version} (${notes.join(', ')})` : version.version,
    );
    option.selected = version.version === model.version;
    select.append(option);
  }

  return el('label', { className: 'version-picker' }, el('span', {}, 'Version'), select);
}

function renderProjects(model: DetailsModel, actions: DetailsActions): HTMLElement {
  const installsByProject = groupInstallsByProject(model.installed?.installs ?? []);

  return renderProjectChoices(
    {
      emptyMessage: 'No .NET projects were found.',
      projects: model.projects.map((project): ProjectChoice => {
        const installs = installsByProject.get(project.uri) ?? [];
        const reasons = [
          ...new Set(
            installs.flatMap((install) => [
              install.reference.updateBlockedReason,
              install.reference.issue,
            ]),
          ),
        ].filter((reason): reason is string => reason !== undefined);
        const versionFile = installs.find((install) => install.reference.versionFile)?.reference
          .versionFile;

        return {
          canInstall: !installs.some((install) => install.reference.updateBlockedReason),
          canUninstall:
            installs.length > 0 &&
            !installs.some((install) => install.reference.removeBlockedReason),
          installed: installs.length > 0,
          installedLabel: installs.length > 0 ? describeInstalls(installs) : undefined,
          name: project.name,
          // Only a plain, textually equal version counts: a range or "1.0" for "1.0.0" is left to
          // be offered rather than guessed at.
          onVersion:
            model.version !== undefined &&
            installs.length > 0 &&
            installs.every(
              (install) =>
                install.reference.version?.toLowerCase() === model.version?.toLowerCase(),
            ),
          notes: reasons.map((reason) => ({
            open: {
              label: `Open ${versionFile?.displayPath ?? project.relativePath}`,
              uri: versionFile?.uri ?? project.uri,
            },
            text: `${reason} `,
          })),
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
    ['Authors', selected.authors],
    [
      'Owners',
      selected.publisher?.ownersFrom
        ? el(
            'span',
            {},
            selected.publisher.name,
            selected.publisher.verified
              ? verifiedMark('The package ID prefix is reserved for this owner.')
              : undefined,
          )
        : undefined,
    ],
    ['License', renderLicense(selected)],
    ['Published', selected.published ? formatDate(selected.published) : undefined],
    [
      'Downloads',
      selected.totalDownloads === undefined ? undefined : formatDownloads(selected.totalDownloads),
    ],
    ['Project', selected.projectUrl ? link(selected.projectUrl, selected.projectUrl) : undefined],
    ['Tags', selected.tags.length > 0 ? selected.tags.join(', ') : undefined],
    ['Source', selected.feedName],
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
    selected.requireLicenseAcceptance
      ? el(
          'p',
          { className: 'notice' },
          'This package requires you to accept its license before installing.',
        )
      : undefined,
    list,
  );
}

function renderLicense(selected: PackageVersionDetails): Node | undefined {
  if (selected.license?.expression) {
    return link(
      selected.license.expression,
      `https://licenses.nuget.org/${encodeURIComponent(selected.license.expression)}`,
    );
  }

  return selected.license?.url ? link('View license', selected.license.url) : undefined;
}

function renderDependencies(selected: PackageVersionDetails): HTMLElement {
  const section = el(
    'section',
    { attributes: { 'aria-label': 'Dependencies' }, className: 'details-section' },
    el('h3', {}, 'Dependencies'),
  );
  const groups = selected.dependencyGroups;

  if (groups.length === 0) {
    section.append(el('p', { className: 'notice' }, 'No dependencies.'));
    return section;
  }

  for (const group of groups) {
    section.append(
      el('h4', {}, group.targetFramework ?? 'All frameworks'),
      el(
        'ul',
        { className: 'dependency-list' },
        ...(group.dependencies.length === 0
          ? [el('li', {}, 'No dependencies')]
          : group.dependencies.map((dependency) =>
              el('li', {}, `${dependency.id} (${dependency.range})`),
            )),
      ),
    );
  }

  return section;
}

function describeInstalls(installs: readonly PackageInstall[]): string {
  const versions = [
    ...new Set(installs.map((install) => install.reference.version ?? 'no version')),
  ];
  const origins = new Set(installs.map((install) => install.reference.versionOrigin));
  const suffix = origins.has('global') ? ' (global)' : origins.has('central') ? ' (central)' : '';
  return `${versions.join(', ')}${suffix}`;
}
