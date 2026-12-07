import { formatCount } from '../text';
import { button, el } from './dom';

/*
 * Choosing which updates to take: a tick box on each row of Updates, a Select all in the heading, and
 * "Update selected (N)" beside Update all. A held package has no tick box: it cannot be chosen, and
 * its row says Held instead. Which packages are chosen is the view's own state, kept by package ID
 * and checked against the list each time it is drawn, so a package that leaves the list, or is
 * held, is never sent.
 */

/** The chosen IDs that are still listed and choosable, in list order. */
export function pruneSelection(
  selected: ReadonlySet<string>,
  selectable: readonly string[],
): Set<string> {
  return new Set(selectable.filter((id) => selected.has(id)));
}

/** The row's tick box: a native checkbox, its own Tab stop, named for the package. */
export function renderRowSelect(
  id: string,
  checked: boolean,
  onChange: (checked: boolean) => void,
  disabled = false,
  /** The name shown on the row, when the ID is a normalised key (Python's). */
  label = id,
): HTMLInputElement {
  const box = el('input', {
    attributes: { 'aria-label': `Select ${label}`, type: 'checkbox' },
    className: 'row-select',
    disabled,
    key: `select:${id}`,
    onChange: (event) => onChange((event.target as HTMLInputElement).checked),
  });
  box.checked = checked;
  return box;
}

/**
 * Select all, for the choosable rows. Mixed while some are chosen, which a screen reader says, and
 * which a click turns into all.
 */
export function renderSelectAll(
  chosen: number,
  choosable: number,
  onChange: (all: boolean) => void,
  disabled = false,
): HTMLElement {
  const box = el('input', {
    attributes: { type: 'checkbox' },
    disabled: disabled || choosable === 0,
    key: 'select-all',
    onChange: () => onChange(chosen < choosable),
  });
  box.checked = choosable > 0 && chosen === choosable;
  box.indeterminate = chosen > 0 && chosen < choosable;
  return el('label', { className: 'select-all' }, box, el('span', {}, 'Select all'));
}

/**
 * "Update selected (N)". The count is its visible text, so a disabled button with none chosen needs
 * no tooltip to say why.
 */
export function renderUpdateSelected(
  count: number,
  onClick: () => void,
  disabled: boolean,
): HTMLButtonElement {
  return button(`Update selected (${String(count)})`, onClick, {
    className: 'secondary',
    disabled: disabled || count === 0,
    key: 'update-selected',
  });
}

/**
 * Where a package is held among the projects shown: nowhere, in some, or in all. The details say
 * it in words, and offer the one action that changes it.
 */
export type HoldState = 'all' | 'none' | 'some';

export function holdState(
  installs: readonly { readonly held?: 'here' | 'shared' | undefined }[],
): HoldState {
  const held = installs.filter((install) => install.held).length;
  return held === 0 ? 'none' : held === installs.length ? 'all' : 'some';
}

/**
 * The details' Hold control: what holding means here, as a live status, and one button that holds
 * the package in the projects shown or releases it. One button with one key, whose name says what
 * it does now, so focus stays on it when the view is drawn again after a click. Partly held, it
 * holds the rest; held only through a project that shares a lock, it has nothing of its own to
 * release and is not shown.
 */
export function renderHoldControl(options: {
  readonly disabled: boolean;
  readonly id: string;
  readonly installs: readonly { readonly held?: 'here' | 'shared' | undefined }[];
  readonly onHold: (held: boolean) => void;
}): HTMLElement {
  const state = holdState(options.installs);
  const held = options.installs.filter((install) => install.held).length;
  const releasable = options.installs.some((install) => install.held === 'here');
  const shared = options.installs.some((install) => install.held === 'shared');
  const text =
    state === 'none'
      ? 'Not held: bulk updates and its own Update can change it.'
      : state === 'all'
        ? 'Held: left out of Update all, Update selected, Update and Consolidate. Installing a version chosen here still works.'
        : `Held in ${String(held)} of ${formatCount(options.installs.length, 'project')}: left out of bulk updates there.`;
  const sharedText = shared
    ? ' Where it shares a version setting with a held one (a lock, a version file, a property), it is held with it, since changing it would move the held one too.'
    : '';
  const release = state === 'all';
  const label = release ? 'Release' : 'Hold';

  return el(
    'div',
    { className: 'hold-control' },
    el('p', { attributes: { role: 'status' }, className: 'hold-state' }, text + sharedText),
    release && !releasable
      ? undefined
      : button(label, () => options.onHold(!release), {
          attributes: { 'aria-label': `${label} ${options.id}` },
          className: 'secondary',
          disabled: options.disabled,
          key: 'details-hold',
        }),
  );
}

/** What the details send to hold or release a package in the projects shown. */
export interface SetHoldMessage {
  readonly held: boolean;
  readonly id: string;
  readonly projectUris: readonly string[];
  readonly type: 'setHold';
}

/** The details' Hold control for the installs shown, or none when the package is not installed. */
export function renderDetailsHold(
  id: string,
  installs: readonly {
    readonly held?: 'here' | 'shared' | undefined;
    readonly projectUri: string;
  }[],
  post: (message: SetHoldMessage) => void,
): HTMLElement | undefined {
  return installs.length === 0
    ? undefined
    : renderHoldControl({
        disabled: false,
        id,
        installs,
        onHold: (held) =>
          post({
            held,
            id,
            projectUris: [...new Set(installs.map((install) => install.projectUri))],
            type: 'setHold',
          }),
      });
}

/** Ticks or unticks rows in the view's own set of chosen updates. */
export function chooseUpdates(
  chosen: Set<string>,
  ids: readonly string[],
  selected: boolean,
): void {
  for (const id of ids) {
    if (selected) {
      chosen.add(id);
    } else {
      chosen.delete(id);
    }
  }
}

/**
 * The package with each held install blocked, for a list only, where a manager's rows read a
 * blocked reason (`changeBlockedReason` or `updateBlockedReason`): the row's Update is disabled and
 * its note says why. Its details are drawn from the package as it came, so an explicit install
 * there still works. A reason the install already has is kept.
 */
export function withHeldBlocked<
  Field extends 'changeBlockedReason' | 'updateBlockedReason',
  Entry extends {
    readonly installs: readonly ({ readonly held?: 'here' | 'shared' | undefined } & {
      readonly [key in Field]?: string | undefined;
    })[];
  },
>(entry: Entry, field: Field): Entry {
  return entry.installs.some((install) => install.held && !install[field])
    ? {
        ...entry,
        installs: entry.installs.map((install) => {
          const reason = install[field] ? undefined : heldReason(install.held);
          return reason ? { ...install, [field]: reason } : install;
        }),
      }
    : entry;
}

/** Whether every install a row speaks for is held, so the row has no tick box and no Update. */
export function allHeld(
  installs: readonly { readonly held?: 'here' | 'shared' | undefined }[],
): boolean {
  return installs.length > 0 && installs.every((install) => install.held);
}

/**
 * The Updates heading's selection controls, before the manager's own Update all: Select all and
 * "Update selected (N)". The manager decides which rows can be chosen and what an update sends; this
 * keeps the controls, their order and their wording the same in every view.
 */
export function renderSelectionActions(options: {
  readonly choosable: readonly string[];
  readonly disabled: boolean;
  readonly onSelect: (ids: readonly string[], selected: boolean) => void;
  readonly onUpdateSelected: (ids: readonly string[]) => void;
  readonly selected: ReadonlySet<string>;
}): HTMLElement[] {
  const chosen = pruneSelection(options.selected, options.choosable);

  return [
    renderSelectAll(
      chosen.size,
      options.choosable.length,
      (all) => options.onSelect(options.choosable, all),
      options.disabled,
    ),
    renderUpdateSelected(
      chosen.size,
      () => options.onUpdateSelected([...chosen]),
      options.disabled,
    ),
  ];
}

/**
 * Why a held install is left alone, for the row's note and a disabled Update or Consolidate: one
 * phrasing in every view.
 */
export function heldReason(held: 'here' | 'shared' | undefined): string | undefined {
  return held === 'here'
    ? 'Held: Update all, Update selected, Update and Consolidate leave it. Release it in its details to change it.'
    : held === 'shared'
      ? 'Held: it shares a version setting with a held one (a lock, a version file, a property), so changing it would move the held one too.'
      : undefined;
}

/**
 * A package's details with its Hold control under the header, where it is seen before the versions
 * and projects. Only an installed package can be held.
 */
export function withHoldControl(
  details: HTMLElement,
  control: HTMLElement | undefined,
): HTMLElement {
  if (control) {
    details.insertBefore(control, details.firstElementChild?.nextSibling ?? null);
  }

  return details;
}
