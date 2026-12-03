import { button, el } from '../../../../src/family/webview/dom';
import { projectLabel } from '../../../../src/family/webview/format';
import type { RepositoryType } from '../shared/names';
import { isValidRepositoryId } from '../shared/names';

export interface AddSourceRequest {
  readonly address: string;
  readonly id: string;
  readonly projectUri: string;
  /** Left out for the usual `composer` type. */
  readonly repositoryType?: RepositoryType;
}

/** What each type asks for and says, so the form changes with the choice and nothing else does. */
const TYPES: Readonly<
  Record<
    RepositoryType,
    {
      readonly address: string;
      readonly field: string;
      readonly label: string;
      readonly note: string;
    }
  >
> = {
  composer: {
    address: 'Repository address',
    field: 'Address',
    label: 'Composer repository (Packagist-style)',
    note: 'Credentials belong in auth.json, not in the address, and an address with a user name or password is refused.',
  },
  vcs: {
    address: 'Repository address',
    field: 'Address',
    label: 'Git repository (VCS)',
    note: 'An https or ssh address, or git@host:owner/repo.git. Credentials belong in auth.json or your git setup, and an address with a user name or password is refused. Composer reads it when it resolves packages; nothing is fetched now.',
  },
  path: {
    address: 'Repository folder',
    field: 'Folder',
    label: 'Local folder',
    note: 'A folder of packages, relative to the project (../packages/*) or absolute. Composer reads it when it resolves packages; nothing is read now.',
  },
};

export interface AddSourceModel {
  /** Why adding is unavailable now, which disables every control and is said in the form. */
  readonly blockedReason?: string | undefined;
  readonly projects: readonly {
    readonly name: string;
    readonly relativePath: string;
    readonly uri: string;
  }[];
}

export interface AddSourceActions {
  readonly add: (request: AddSourceRequest) => void;
  readonly cancel: () => void;
}

const CHOOSE = 'Choose a project.';
const ENTER_ID =
  'Enter an id of letters, digits, dots, hyphens and underscores, at most 64, and not only digits.';
const ENTER_ADDRESS = 'Enter the repository address.';
const ENTER_FOLDER = 'Enter the repository folder.';

/**
 * The form that adds a `composer` repository to one project. Its elements are made once and kept, so
 * what is typed, the focus and the cursor survive every state the host sends. Nothing typed here is
 * kept anywhere else: the address is the one place a credential could be pasted, so it is neither
 * saved with the view's state nor shown as text, and it is emptied as soon as the form closes. The
 * host decides everything about it; this only says what is missing.
 */
export class AddSourceForm {
  public readonly element: HTMLFormElement;
  private readonly address: HTMLInputElement;
  private readonly addressLabel: HTMLElement;
  private blocked: string | undefined;
  private readonly id: HTMLInputElement;
  private readonly note: HTMLElement;
  private readonly project: HTMLSelectElement;
  /** What Add is waiting for, in the form itself: a tooltip on a disabled button says it to no one. */
  private readonly reason: HTMLElement;
  private readonly repositoryType: HTMLSelectElement;
  private projects = '';
  private readonly submit: HTMLButtonElement;
  private readonly cancel: HTMLButtonElement;

  public constructor(private readonly actions: AddSourceActions) {
    const text = (
      key: string,
      label: string,
      attributes: Record<string, string>,
    ): HTMLInputElement =>
      el('input', {
        attributes: {
          autocomplete: 'off',
          'aria-label': label,
          spellcheck: 'false',
          type: 'text',
          ...attributes,
        },
        key,
        onInput: () => this.refresh(),
      });

    this.id = text('source-add-id', 'Repository id', { maxlength: '64' });
    this.address = text('source-add-address', 'Repository address', {
      inputmode: 'url',
      maxlength: '2048',
    });
    this.repositoryType = el(
      'select',
      {
        attributes: { 'aria-label': 'Repository type' },
        key: 'source-add-type',
        onChange: () => this.refresh(),
      },
      ...(Object.keys(TYPES) as RepositoryType[]).map((type) =>
        el('option', { attributes: { value: type } }, TYPES[type].label),
      ),
    );
    this.addressLabel = el('span', {}, 'Address');
    this.note = el('p', { className: 'source-form-note' });
    this.reason = el('p', { className: 'source-form-note', key: 'source-add-reason' });
    this.project = el('select', {
      attributes: { 'aria-label': 'Project' },
      key: 'source-add-project',
      onChange: () => this.refresh(),
    });
    this.submit = el('button', { attributes: { type: 'submit' }, key: 'source-add-submit' }, 'Add');
    this.cancel = button('Cancel', () => actions.cancel(), {
      className: 'secondary',
      key: 'source-add-cancel',
    });

    this.element = el(
      'form',
      {
        attributes: { 'aria-label': 'Add a repository', novalidate: '' },
        className: 'source-form',
      },
      el('label', { className: 'source-field' }, el('span', {}, 'Type'), this.repositoryType),
      el('label', { className: 'source-field' }, el('span', {}, 'Id'), this.id),
      el('label', { className: 'source-field' }, this.addressLabel, this.address),
      el('label', { className: 'source-field' }, el('span', {}, 'Project'), this.project),
      this.note,
      el(
        'p',
        { className: 'source-form-note' },
        'It is added first, so it is searched before the repositories the project already declares.',
      ),
      this.reason,
      el('div', { className: 'source-form-actions' }, this.submit, this.cancel),
    );
    this.element.addEventListener('submit', (event) => {
      event.preventDefault();
      this.send();
    });
  }

  /** Brings the form up to date with the host's state, leaving what the user typed alone. */
  public update(model: AddSourceModel): void {
    this.blocked = model.blockedReason;
    this.showProjects(model.projects);
    this.refresh();
  }

  public focus(): void {
    this.id.focus();
  }

  /** Empties the form, so what was pasted is not kept for longer than it is needed. */
  public clear(): void {
    this.id.value = '';
    this.address.value = '';
    this.repositoryType.value = 'composer';
    this.project.value =
      this.project.options.length === 1 ? (this.project.options[0]?.value ?? '') : '';
    this.refresh();
  }

  private showProjects(projects: AddSourceModel['projects']): void {
    const signature = JSON.stringify(projects.map((found) => [found.uri, found.name]));

    if (signature === this.projects) {
      return;
    }

    const chosen = this.project.value;
    this.projects = signature;
    this.project.replaceChildren(
      ...(projects.length === 1
        ? []
        : [el('option', { attributes: { value: '' } }, 'Choose a project')]),
      ...projects.map((found) =>
        el('option', { attributes: { value: found.uri } }, projectLabel(found, projects)),
      ),
    );
    this.project.value = projects.some((found) => found.uri === chosen)
      ? chosen
      : projects.length === 1
        ? (projects[0]?.uri ?? '')
        : '';
  }

  /** What stops the form being sent, said once, so a disabled Add always has its reason in view. */
  private missing(): string | undefined {
    return (
      this.blocked ??
      (this.project.value === ''
        ? CHOOSE
        : !isValidRepositoryId(this.id.value.trim())
          ? ENTER_ID
          : this.address.value.trim() === ''
            ? this.chosenType() === 'path'
              ? ENTER_FOLDER
              : ENTER_ADDRESS
            : undefined)
    );
  }

  private chosenType(): RepositoryType {
    return this.repositoryType.value in TYPES
      ? (this.repositoryType.value as RepositoryType)
      : 'composer';
  }

  private refresh(): void {
    const missing = this.missing();
    const frozen = this.blocked !== undefined;
    const type = TYPES[this.chosenType()];

    this.addressLabel.textContent = type.field;
    this.address.setAttribute('aria-label', type.address);
    this.note.textContent = type.note;

    for (const control of [this.repositoryType, this.id, this.address, this.project]) {
      control.disabled = frozen;
    }

    this.submit.disabled = missing !== undefined;
    this.reason.textContent = missing ?? '';
    this.reason.hidden = missing === undefined;
  }

  private send(): void {
    if (this.missing() !== undefined) {
      return;
    }

    const repositoryType = this.chosenType();

    this.actions.add({
      address: this.address.value.trim(),
      id: this.id.value.trim(),
      projectUri: this.project.value,
      ...(repositoryType === 'composer' ? {} : { repositoryType }),
    });
  }
}
