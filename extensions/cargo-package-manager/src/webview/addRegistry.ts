import { button, el } from '../../../../src/family/webview/dom';
import { projectLabel } from '../../../../src/family/webview/format';
import { isValidRegistryName } from '../shared/names';

export interface AddRegistryRequest {
  readonly index: string;
  readonly name: string;
  readonly rootUri: string;
}

export interface AddRegistryModel {
  /** Why adding is unavailable now, which disables every control and is said in the form. */
  readonly blockedReason?: string | undefined;
  /** The Cargo workspace roots and lone packages, whose folder's `.cargo/config.toml` gets it. */
  readonly roots: readonly {
    readonly name: string;
    readonly relativePath: string;
    readonly uri: string;
  }[];
}

export interface AddRegistryActions {
  readonly add: (request: AddRegistryRequest) => void;
  readonly cancel: () => void;
}

const CHOOSE = 'Choose a workspace.';
const ENTER_NAME =
  'Enter a name: a letter or _ first, then letters, digits, - or _, at most 64, and not crates-io.';
const ENTER_ADDRESS = 'Enter the address of the registry’s sparse index.';

/**
 * The form that adds a sparse registry to a Cargo workspace's `.cargo/config.toml`. Its elements are
 * made once and kept, so what is typed survives every state the host sends. The address is the one
 * place a credential could be pasted, so it is neither saved with the view's state nor shown as
 * text, and it is emptied as soon as the form closes. The host decides everything about it.
 */
export class AddRegistryForm {
  public readonly element: HTMLFormElement;
  private readonly address: HTMLInputElement;
  private blocked: string | undefined;
  private readonly name: HTMLInputElement;
  private readonly root: HTMLSelectElement;
  private readonly reason: HTMLElement;
  private roots = '';
  private readonly submit: HTMLButtonElement;

  public constructor(private readonly actions: AddRegistryActions) {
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

    this.name = text('registry-add-name', 'Registry name', { maxlength: '64' });
    this.address = text('registry-add-address', 'Sparse index address', {
      inputmode: 'url',
      maxlength: '2048',
    });
    this.root = el('select', {
      attributes: { 'aria-label': 'Workspace' },
      key: 'registry-add-root',
      onChange: () => this.refresh(),
    });
    this.reason = el('p', { className: 'source-form-note', key: 'registry-add-reason' });
    this.submit = el(
      'button',
      { attributes: { type: 'submit' }, key: 'registry-add-submit' },
      'Add',
    );

    this.element = el(
      'form',
      {
        attributes: { 'aria-label': 'Add a registry', novalidate: '' },
        className: 'source-form',
      },
      el('label', { className: 'source-field' }, el('span', {}, 'Name'), this.name),
      el('label', { className: 'source-field' }, el('span', {}, 'Index'), this.address),
      el('label', { className: 'source-field' }, el('span', {}, 'Workspace'), this.root),
      el(
        'p',
        { className: 'source-form-note' },
        'A sparse index (https://…, or http:// to this machine), written to .cargo/config.toml in the workspace’s folder. A token belongs in the environment or your own Cargo configuration, never in the address: one with a user name, password, query or fragment is refused.',
      ),
      this.reason,
      el(
        'div',
        { className: 'source-form-actions' },
        this.submit,
        button('Cancel', () => actions.cancel(), {
          className: 'secondary',
          key: 'registry-add-cancel',
        }),
      ),
    );
    this.element.addEventListener('submit', (event) => {
      event.preventDefault();
      this.send();
    });
  }

  public update(model: AddRegistryModel): void {
    this.blocked = model.blockedReason;
    this.showRoots(model.roots);
    this.refresh();
  }

  public focus(): void {
    this.name.focus();
  }

  /** Empties the form, so what was pasted is not kept for longer than it is needed. */
  public clear(): void {
    this.name.value = '';
    this.address.value = '';
    this.root.value = this.root.options.length === 1 ? (this.root.options[0]?.value ?? '') : '';
    this.refresh();
  }

  private showRoots(roots: AddRegistryModel['roots']): void {
    const signature = JSON.stringify(roots.map((found) => [found.uri, found.name]));

    if (signature === this.roots) {
      return;
    }

    const chosen = this.root.value;
    this.roots = signature;
    this.root.replaceChildren(
      ...(roots.length === 1
        ? []
        : [el('option', { attributes: { value: '' } }, 'Choose a workspace')]),
      ...roots.map((found) =>
        el('option', { attributes: { value: found.uri } }, projectLabel(found, roots)),
      ),
    );
    this.root.value = roots.some((found) => found.uri === chosen)
      ? chosen
      : roots.length === 1
        ? (roots[0]?.uri ?? '')
        : '';
  }

  private missing(): string | undefined {
    return (
      this.blocked ??
      (this.root.value === ''
        ? CHOOSE
        : !isValidRegistryName(this.name.value.trim())
          ? ENTER_NAME
          : this.address.value.trim() === ''
            ? ENTER_ADDRESS
            : undefined)
    );
  }

  private refresh(): void {
    const missing = this.missing();
    const frozen = this.blocked !== undefined;

    for (const control of [this.name, this.address, this.root]) {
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

    this.actions.add({
      index: this.address.value.trim(),
      name: this.name.value.trim(),
      rootUri: this.root.value,
    });
  }
}
