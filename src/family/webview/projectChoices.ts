import { renderDisclosurePanel, renderInfoButton } from './disclosure';
import { button, codicon, el } from './dom';
import { projectLabel } from './format';

/** A line under a project, optionally ending in a button that opens the file it is about. */
export interface ProjectNote {
  readonly open?:
    | {
        /** A name the host looks for in the file, so the file opens at that entry. */
        readonly find?: string | undefined;
        readonly label: string;
        readonly uri: string;
      }
    | undefined;
  readonly text: string;
}

/**
 * One project in the details panel, already phrased for display. The manager decides what blocks an
 * install or removal and what to say about it; the family only lays the choices out and combines
 * them into the actions' targets.
 */
export interface ProjectChoice {
  /** Whether installing or updating the package in this project is allowed. */
  readonly canInstall: boolean;
  /** Whether removing the package from this project is allowed. */
  readonly canUninstall: boolean;
  /** Whether the package is already declared in this project. */
  readonly installed: boolean;
  /** The installed versions, shown beside the name; defaults to "Installed", or "Not installed". */
  readonly installedLabel?: string | undefined;
  readonly name: string;
  readonly notes: readonly ProjectNote[];
  /**
   * Whether the package in this project is already on the version being offered, so installing it
   * would change nothing. A manager sets it only when it is sure; the family then leaves the project
   * out of what Install acts on and says so, instead of offering a change that cannot happen.
   */
  readonly onVersion?: boolean;
  readonly relativePath: string;
  readonly uri: string;
}

/** Another way to install, offered behind the Install button's disclosure. */
export interface InstallAlternative {
  readonly id: string;
  /** Said after "Install <version>", for example "as a dev dependency". */
  readonly phrase: string;
}

/**
 * What is true of the projects but does not bear on a change, such as the platform they target. It
 * is said once, behind a button in the heading, because every package of a project would otherwise
 * repeat it on every project row.
 */
export interface ProjectAbout {
  readonly lines: readonly string[];
  readonly onToggle: () => void;
  readonly open: boolean;
}

export interface ProjectChoicesModel {
  readonly about?: ProjectAbout | undefined;
  /**
   * Further ways to install, which apply only to projects that do not declare the package yet, since
   * they would otherwise mean moving it. Without any, the disclosure is not drawn.
   */
  readonly alternatives?: readonly InstallAlternative[];
  /** Whether the disclosure is open; the app keeps it, because every state post draws the panel again. */
  readonly alternativesOpen?: boolean;
  readonly emptyMessage: string;
  readonly projects: readonly ProjectChoice[];
  /**
   * Why the actions are unavailable, when the manager cannot change anything at all. It is shown
   * beside the disabled buttons and as their tooltip, so a disabled button always says why.
   */
  readonly readOnlyReason?: string | undefined;
  readonly selection: ReadonlySet<string>;
  readonly version?: string | undefined;
  readonly writable: boolean;
}

export interface ProjectChoicesActions {
  /** `alternative` is the id of the one chosen from the disclosure, absent for the plain Install. */
  readonly install: (projectUris: string[], alternative?: string) => void;
  readonly openFile: (uri: string, find?: string) => void;
  readonly selectProjects: (projectUris: string[], selected: boolean) => void;
  /** Absent when the model offers no alternatives. */
  readonly toggleAlternatives?: () => void;
  readonly uninstall: (projectUris: string[]) => void;
}

/** The Projects section of the details panel: a checkbox per project, then Install and Uninstall. */
export function renderProjectChoices(
  model: ProjectChoicesModel,
  actions: ProjectChoicesActions,
): HTMLElement {
  const selected = model.projects.filter((project) => model.selection.has(project.uri));
  const installTargets = selected.filter((project) => project.canInstall && !project.onVersion);
  const uninstallTargets = selected.filter((project) => project.canUninstall);
  // The label describes what the selection is, so it counts the projects already on the version too.
  const labelled = selected.filter((project) => project.canInstall);
  const installedTargets = labelled.filter((project) => project.installed);
  // When every project that could take the version already has it, the button says so: one that
  // looks usable and then does nothing is the worse answer. A mixed selection says nothing on the
  // rows, because a line that appears with the selection moves the rows beneath it; the version each
  // project shows is the answer, and Install quietly leaves out the ones that have it.
  const alreadyThere =
    model.writable &&
    model.version !== undefined &&
    installTargets.length === 0 &&
    labelled.some((project) => project.onVersion);
  const installLabel =
    labelled.length > 0 && installedTargets.length === labelled.length
      ? 'Update'
      : installedTargets.length === 0
        ? 'Install'
        : 'Install / Update';
  const freshTargets = installTargets.filter((project) => !project.installed);
  const alternatives = actions.toggleAlternatives ? (model.alternatives ?? []) : [];
  // Said in the section, not only as a tooltip: when the choice is unavailable only because of the
  // projects selected, nothing else on screen explains it. A read-only reason is already shown.
  const alternativeNote =
    alternatives.length > 0 &&
    model.writable &&
    model.version !== undefined &&
    freshTargets.length === 0
      ? 'More ways to install apply only to a project that does not declare the package yet.'
      : undefined;
  const alternativeReason = model.readOnlyReason ?? alternativeNote;
  const allUris = model.projects.map((project) => project.uri);
  const allSelected = allUris.length > 0 && allUris.every((uri) => model.selection.has(uri));

  const aboutNote =
    model.about && model.about.lines.length > 0
      ? {
          key: 'project-about',
          onToggle: model.about.onToggle,
          open: model.about.open,
          lines: model.about.lines,
        }
      : undefined;
  const list = el('ul', { attributes: { 'aria-label': 'Projects' }, className: 'project-choices' });

  for (const project of model.projects) {
    const checkbox = el('input', {
      attributes: { type: 'checkbox' },
      key: `project:${project.uri}`,
      onChange: (event) =>
        actions.selectProjects([project.uri], (event.target as HTMLInputElement).checked),
    });
    checkbox.checked = model.selection.has(project.uri);

    list.append(
      el(
        'li',
        { className: 'project-choice' },
        el(
          'label',
          {},
          checkbox,
          el('span', { className: 'project-name' }, projectLabel(project, model.projects)),
          renderInstalledState(project),
        ),
        ...project.notes.map((note) => renderNote(note, project, actions)),
      ),
    );
  }

  const installButton = button(
    alreadyThere
      ? `Already on ${model.version}`
      : model.version
        ? `${installLabel} ${model.version}`
        : installLabel,
    () => actions.install(installTargets.map((project) => project.uri)),
    {
      disabled: !model.writable || !model.version || installTargets.length === 0,
      key: 'details-install',
      ...(model.readOnlyReason ? { title: model.readOnlyReason } : {}),
    },
  );
  // When none of the choices could be used, the button that opens them is as unavailable as they are.
  // An open panel keeps its button, so it can still be closed.
  const alternativesUnavailable = !model.writable || !model.version || freshTargets.length === 0;
  const moreButton = (): HTMLButtonElement =>
    el(
      'button',
      {
        attributes: {
          'aria-controls': 'install-alternatives',
          'aria-expanded': String(model.alternativesOpen === true),
          'aria-label': 'More ways to install',
          type: 'button',
        },
        className: 'split-more',
        disabled: alternativesUnavailable && model.alternativesOpen !== true,
        key: 'details-install-more',
        onClick: () => actions.toggleAlternatives?.(),
        title: alternativesUnavailable
          ? (alternativeReason ?? 'More ways to install')
          : 'More ways to install',
      },
      codicon(model.alternativesOpen ? 'chevron-up' : 'chevron-down'),
    );

  return el(
    'section',
    { attributes: { 'aria-label': 'Projects' }, className: 'details-section' },
    el(
      'div',
      { className: 'section-heading' },
      el('h3', {}, 'Projects'),
      el(
        'span',
        { className: 'heading-actions' },
        aboutNote
          ? renderInfoButton({ ...aboutNote, icon: 'info', label: 'About these projects' })
          : undefined,
        model.projects.length > 1
          ? button(
              allSelected ? 'Select none' : 'Select all',
              () => actions.selectProjects(allUris, !allSelected),
              { className: 'inline-link', key: 'select-all' },
            )
          : undefined,
      ),
    ),
    aboutNote
      ? renderDisclosurePanel(
          aboutNote,
          ...aboutNote.lines.map((line) => el('p', { className: 'project-about' }, line)),
        )
      : undefined,
    model.projects.length === 0 ? el('p', { className: 'notice' }, model.emptyMessage) : list,
    model.readOnlyReason
      ? el('p', { className: 'notice', key: 'read-only-reason' }, model.readOnlyReason)
      : undefined,
    alternativeNote
      ? el('p', { className: 'notice', key: 'alternatives-reason' }, alternativeNote)
      : undefined,
    el(
      'div',
      { className: 'details-actions' },
      // One control to the eye: the same colours, with a line between the two halves.
      alternatives.length > 0
        ? el('span', { className: 'split-button' }, installButton, moreButton())
        : installButton,
      button('Uninstall', () => actions.uninstall(uninstallTargets.map((project) => project.uri)), {
        className: 'danger',
        disabled: !model.writable || uninstallTargets.length === 0,
        key: 'details-uninstall',
        ...(model.readOnlyReason ? { title: model.readOnlyReason } : {}),
      }),
    ),
    alternatives.length > 0 && model.alternativesOpen
      ? el(
          'div',
          { attributes: { id: 'install-alternatives' }, className: 'details-actions' },
          ...alternatives.map((alternative) =>
            button(
              `Install ${model.version ?? ''} ${alternative.phrase}`.replace('  ', ' '),
              () =>
                actions.install(
                  freshTargets.map((project) => project.uri),
                  alternative.id,
                ),
              {
                className: 'secondary',
                disabled: alternativesUnavailable,
                key: `details-install-${alternative.id}`,
                ...(alternativeReason ? { title: alternativeReason } : {}),
              },
            ),
          ),
        )
      : undefined,
  );
}

/**
 * What the project has, apart from what it is told. A project with the package gets a chip in the
 * badge colours and a tick; one without says so in plain text, so the two do not look alike.
 */
function renderInstalledState(project: ProjectChoice): HTMLElement {
  return project.installed
    ? el(
        'code',
        { className: 'version installed' },
        codicon('check'),
        el('span', { className: 'version-label' }, project.installedLabel ?? 'Installed'),
      )
    : el('span', { className: 'not-installed' }, project.installedLabel ?? 'Not installed');
}

function renderNote(
  note: ProjectNote,
  project: ProjectChoice,
  actions: ProjectChoicesActions,
): HTMLElement {
  const open = note.open;

  return el(
    'div',
    { className: 'project-note' },
    note.text,
    open
      ? button(open.label, () => actions.openFile(open.uri, open.find), {
          className: 'inline-link',
          key: `open:${project.uri}`,
        })
      : undefined,
  );
}

/** Groups a package's installs by the project that declares them, keeping their order. */
export function groupInstallsByProject<Install extends { readonly projectUri: string }>(
  installs: readonly Install[],
): Map<string, Install[]> {
  const byProject = new Map<string, Install[]>();

  for (const install of installs) {
    byProject.set(install.projectUri, [...(byProject.get(install.projectUri) ?? []), install]);
  }

  return byProject;
}
