import { renderNamedText } from '../../../../src/family/webview/nameList';
import { formatCount } from '../../../../src/family/text';
import { renderInstalledAdvisories } from '../../../../src/family/webview/advisories';
import { notice } from '../../../../src/family/webview/chrome';
import { renderDetailsHeader } from '../../../../src/family/webview/detailsHeader';
import { button, el } from '../../../../src/family/webview/dom';
import { projectLabel } from '../../../../src/family/webview/format';
import { badge, packageIcon } from '../../../../src/family/webview/packageRow';
import type { ProjectChoice } from '../../../../src/family/webview/projectChoices';
import {
  groupInstallsByProject,
  renderProjectChoices,
} from '../../../../src/family/webview/projectChoices';
import { isRange } from '../shared/coordinates';
import type { PackageDetails, PackageInstall, PomPlace, ProjectSummary } from '../shared/model';
import { distinct, uncheckedText } from './checks';
import { changeNote, placeholderOf, sharedNote } from './lists';

export interface DetailsActions {
  readonly back: () => void;
  readonly install: (projectUris: string[]) => void;
  /** Opens a workspace POM the host read, at a line it read. */
  readonly open: (uri: string, line: number | undefined) => void;
  readonly selectProjects: (projectUris: string[], selected: boolean) => void;
  readonly selectVersion: (version: string) => void;
  readonly toggleAdvisories: () => void;
  readonly uninstall: (projectUris: string[]) => void;
}

export interface DetailsModel {
  /** Whether the advisories are showing; the app keeps it, because every state post draws again. */
  readonly advisoriesOpen: boolean;
  readonly artifactId: string;
  /** What the repositories said of the artifact's versions, once they have. */
  readonly central: {
    readonly data?: PackageDetails;
    readonly error?: string;
    readonly loading: boolean;
    /** Where they were asked: `Maven Central`, or the repositories the user's settings name. */
    readonly place: string;
  };
  readonly groupId: string;
  readonly id: string;
  /** The declarations in the projects in scope; none for an artifact found by Browse alone. */
  readonly installs: readonly PackageInstall[];
  readonly projects: readonly ProjectSummary[];
  /** Why a change cannot be made now, shown beside the disabled buttons. */
  readonly readOnlyReason?: string;
  readonly selection: ReadonlySet<string>;
  /** The version Install would set, chosen from what Central lists. */
  readonly version?: string;
  /** Whether a change can be made now: a trusted workspace, and none already running. */
  readonly writable: boolean;
}

/**
 * A package's details: the advisories that cover the versions in use, what Maven Central lists for
 * the artifact with a version to install, the projects to install it in or remove it from, and, for
 * each declaration, the version, how it is written and where it was set, with Open for a place in
 * the workspace and, when there is no update, why.
 */
export function renderDetails(model: DetailsModel, actions: DetailsActions): HTMLElement {
  return el(
    'section',
    { attributes: { 'aria-label': `${model.id} details` }, className: 'details' },
    renderDetailsHeader({
      icon: packageIcon(undefined, placeholderOf(model.artifactId)),
      onBack: actions.back,
      subtitle: model.groupId,
      title: model.artifactId,
    }),
    renderInstalledAdvisories({
      installs: model.installs.flatMap((install) =>
        install.version === undefined
          ? []
          : [
              {
                projectName: install.projectName,
                version: install.version,
                vulnerabilities: install.vulnerabilities,
              },
            ],
      ),
      key: 'advisories',
      noun: 'declared',
      onToggle: actions.toggleAdvisories,
      open: model.advisoriesOpen,
    }),
    model.installs.length === 0
      ? notice('No pom.xml of this workspace declares this artifact.')
      : undefined,
    renderCentral(model.central),
    model.central.data ? renderVersionPicker(model, actions) : undefined,
    renderProjects(model, actions),
    ...model.installs.map((install, index) =>
      renderInstall(install, index, model.projects, actions),
    ),
  );
}

/** The versions Central lists, newest first; a failure says so and is never read as "none". */
function renderCentral(central: DetailsModel['central']): HTMLElement {
  const data = central.data;
  const rows: [string, string | undefined][] = [
    ['Latest', data?.latest],
    ['Latest release', data?.release],
    ['Versions listed', data ? String(data.total) : undefined],
  ];
  const list = el('dl', { className: 'metadata' });
  const heading = placeHeading(central.place);

  for (const [label, value] of rows) {
    if (value !== undefined) {
      list.append(el('dt', {}, label), el('dd', {}, value));
    }
  }

  return el(
    'section',
    { attributes: { 'aria-label': heading }, className: 'details-section' },
    el('h3', { className: 'section-heading' }, heading),
    central.loading && !data
      ? notice(`Asking ${central.place} for its versions...`, 'progress')
      : undefined,
    central.error ? notice(central.error, 'warning') : undefined,
    data ? list : undefined,
    data
      ? el(
          'ul',
          {
            attributes: {
              'aria-label': `Versions ${heading.charAt(0).toLowerCase()}${heading.slice(1)}, newest first`,
            },
            className: 'version-list',
          },
          ...data.versions.map((entry) =>
            el(
              'li',
              {},
              entry.version,
              ...(entry.prerelease ? [' ', badge('pre-release', 'prerelease')] : []),
            ),
          ),
        )
      : undefined,
    data && data.total > data.versions.length
      ? el(
          'p',
          { className: 'summary' },
          `The newest ${formatCount(data.versions.length, 'version')} of ${String(data.total)} are shown.`,
        )
      : undefined,
  );
}

function renderVersionPicker(model: DetailsModel, actions: DetailsActions): HTMLElement {
  const inUse = new Set(model.installs.flatMap((install) => install.version ?? []));
  const select = el('select', {
    attributes: { 'aria-label': 'Version to install' },
    key: 'details-version',
    onChange: (event) => actions.selectVersion((event.target as HTMLSelectElement).value),
  });

  for (const entry of model.central.data?.versions ?? []) {
    const marks = [
      inUse.has(entry.version) ? 'in use' : undefined,
      entry.prerelease ? 'pre-release' : undefined,
    ].filter((mark) => mark !== undefined);
    const option = el(
      'option',
      { attributes: { value: entry.version } },
      marks.length > 0 ? `${entry.version} (${marks.join(', ')})` : entry.version,
    );
    option.selected = entry.version === model.version;
    select.append(option);
  }

  return el('label', { className: 'version-picker' }, el('span', {}, 'Version'), select);
}

/**
 * The projects to install the chosen version in or remove the artifact from. A project that
 * declares it changes the version where it is set, which the host may have refused, with why; one
 * that does not gets a `<dependency>` added to its own `<dependencies>`.
 */
function renderProjects(model: DetailsModel, actions: DetailsActions): HTMLElement {
  const byProject = groupInstallsByProject(model.installs);

  return renderProjectChoices(
    {
      emptyMessage: 'No pom.xml was found in this workspace.',
      projects: model.projects.map((project): ProjectChoice => {
        // Install changes a plain declaration; one in a profile or with a classifier is left.
        const installs = (byProject.get(project.uri) ?? []).filter(
          (install) => !install.profile && !install.type && !install.classifier,
        );
        const all = byProject.get(project.uri) ?? [];
        const reasons = distinct([
          ...installs.map(changeNote),
          ...all.map((install) => install.removeBlockedReason),
          project.problem,
        ]);

        return {
          canInstall:
            project.problem === undefined &&
            (installs.length === 0 || installs.some((install) => !install.changeBlockedReason)),
          canUninstall: all.some((install) => !install.removeBlockedReason),
          installed: installs.length > 0,
          installedLabel:
            all.length > 0
              ? distinct(all.map((install) => install.version ?? 'version not worked out')).join(
                  ', ',
                )
              : undefined,
          name: project.name,
          onVersion:
            model.version !== undefined &&
            installs.length > 0 &&
            installs.every((install) => install.version === model.version),
          notes: [
            {
              open: { label: project.relativePath, uri: project.uri },
              text: 'Declared in ',
            },
            ...reasons.map((text) => ({ text })),
          ],
          relativePath: project.relativePath,
          uri: project.uri,
        };
      }),
      selection: model.selection,
      version: model.version !== undefined && !isRange(model.version) ? model.version : undefined,
      writable: model.writable,
      ...(model.readOnlyReason ? { readOnlyReason: model.readOnlyReason } : {}),
    },
    {
      install: (projectUris) => actions.install(projectUris),
      openFile: (uri) => actions.open(uri, undefined),
      selectProjects: actions.selectProjects,
      uninstall: actions.uninstall,
    },
  );
}

function renderInstall(
  install: PackageInstall,
  index: number,
  projects: readonly ProjectSummary[],
  actions: DetailsActions,
): HTMLElement {
  const project = projects.find((candidate) => candidate.uri === install.projectUri);
  const name = project ? projectLabel(project, projects) : install.projectName;
  const heading = install.profile ? `${name}, ${install.profile}` : name;
  const rows: [string, Node | string | undefined][] = [
    ['Version', install.version ?? 'Not worked out'],
    ['Update', install.updateVersion],
    ['Changing it', changingIt(install)],
    ['As written', install.written],
    ['Set', placed(install.origin.summary, install.origin.place, `origin:${index}`, actions)],
    ['Scope', install.scope],
    ['Type', install.type],
    ['Classifier', install.classifier],
    ['Optional', install.optional ? 'Yes' : undefined],
    [
      'Inherited from',
      install.inheritedFrom
        ? placed(
            describe(install.inheritedFrom),
            install.inheritedFrom,
            `inherited:${index}`,
            actions,
          )
        : undefined,
    ],
  ];
  const list = el('dl', { className: 'metadata' });

  for (const [label, value] of rows) {
    if (value !== undefined) {
      list.append(el('dt', {}, label), el('dd', {}, value));
    }
  }

  return el(
    'section',
    { attributes: { 'aria-label': heading }, className: 'details-section' },
    el(
      'h3',
      { className: 'section-heading' },
      heading,
      openButton(install.declaredAt, `declaration:${index}`, 'Open the declaration in', actions),
    ),
    install.problem ? notice(install.problem, 'warning') : undefined,
    uncheckedText(install) ? notice(uncheckedText(install) ?? '', 'info') : undefined,
    list,
  );
}

function describe(place: PomPlace): string {
  return place.line === undefined ? place.label : `${place.label} line ${place.line}`;
}

/** The text, with Open beside it when the place is a workspace POM; a remote POM is only named. */
function placed(
  text: string,
  place: PomPlace | undefined,
  key: string,
  actions: DetailsActions,
): HTMLElement {
  const open = place ? openButton(place, key, 'Open', actions) : undefined;

  return el('span', {}, text, open ? el('span', {}, ' ', open) : undefined);
}

/** Only a workspace POM can be opened; a remote one has no button rather than a disabled one. */
function openButton(
  place: PomPlace,
  key: string,
  label: string,
  actions: DetailsActions,
): HTMLElement | undefined {
  const uri = place.uri;

  return uri === undefined
    ? undefined
    : button('Open', () => actions.open(uri, place.line), {
        attributes: { 'aria-label': `${label} ${describe(place)}` },
        className: 'secondary',
        key,
      });
}

/** The heading of the versions: on Maven Central, or in the repositories the settings name. */
export function placeHeading(place: string): string {
  return place === 'Maven Central' ? 'On Maven Central' : 'In your repositories';
}

/** Why it cannot be changed, or every project a change also moves, behind Show all past a few. */
function changingIt(install: PackageInstall): Node | string | undefined {
  const shared = sharedNote(install);

  return (
    install.changeBlockedReason ?? (shared ? el('span', {}, ...renderNamedText(shared)) : undefined)
  );
}
