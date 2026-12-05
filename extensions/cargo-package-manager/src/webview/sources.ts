import type { ChangeState } from '../../../../src/family/webview/changeState';
import { titleReason } from '../../../../src/family/webview/changeState';
import type { Child } from '../../../../src/family/webview/dom';
import { button } from '../../../../src/family/webview/dom';
import type { SourceRowModel } from '../../../../src/family/webview/sourceList';
import { openFileButton, renderSourceList } from '../../../../src/family/webview/sourceList';
import type { RegistrySource } from '../shared/model';

export interface SourceActions {
  readonly open: (uri: string) => void;
  readonly openUserConfig: () => void;
  /** Removes a registry a workspace file declares, by the row's key; the host confirms first. */
  readonly remove: (key: string) => void;
}

/** What a kind is called on a row. */
const KINDS: Readonly<Record<string, string>> = {
  'crates.io': 'crates.io',
  directory: 'folder source',
  git: 'Git source',
  'git-index': 'Git index',
  'local-registry': 'local registry',
  sparse: 'sparse index',
  unknown: 'address not shown',
};

/** Whether a row has an Open button, which is when the warning about what Open shows applies. */
export function hasOpenButton(sources: readonly RegistrySource[]): boolean {
  return sources.some((source) => source.file !== undefined || source.userFile === true);
}

/**
 * The places crates come from: crates.io and each registry and source a configuration declares. A
 * row says the kind, the host of its address (or the folder of a local source) and where it is
 * declared, never the address, a token or the user's path. Open shows the file that declares it.
 */
export function renderRegistrySources(
  sources: readonly RegistrySource[],
  actions: SourceActions,
  change: ChangeState,
): HTMLElement {
  return renderSourceList(
    'Registries and sources',
    sources.map((source): SourceRowModel => ({
      actions: [openAction(source, actions), removeAction(source, actions, change)],
      location: [KINDS[source.kind] ?? source.kind, ...(source.place ? [source.place] : [])].join(
        ' · ',
      ),
      name: source.name,
      ...usedBy(source),
      origin: originOf(source),
    })),
  );
}

function openAction(source: RegistrySource, actions: SourceActions): Child {
  if (source.file) {
    const { uri } = source.file;

    return openFileButton({
      key: `source-open:${source.key}`,
      name: `Open ${source.origin}`,
      onOpen: () => actions.open(uri),
    });
  }

  return source.userFile
    ? openFileButton({
        key: `source-open:${source.key}`,
        name: 'Open your own Cargo configuration',
        onOpen: actions.openUserConfig,
      })
    : undefined;
}

/** Remove, on a registry a workspace file declares; disabled, with the reason, while it cannot go. */
function removeAction(source: RegistrySource, actions: SourceActions, change: ChangeState): Child {
  if (!source.removable) {
    return undefined;
  }

  return button('Remove', () => actions.remove(source.key), {
    attributes: { 'aria-label': `Remove the registry ${source.name} from ${source.origin}` },
    className: 'secondary',
    disabled: !change.writable || source.removeBlockedReason !== undefined,
    key: `source-remove:${source.key}`,
    title: source.removeBlockedReason ?? titleReason(change),
  });
}

function originOf(source: RegistrySource): string {
  const declared = source.origin === 'Built in' ? 'Built in' : `Declared in ${source.origin}`;

  return [
    declared,
    ...(source.reason ? [source.reason] : []),
    ...(source.removeBlockedReason ? [`Not removable here: ${source.removeBlockedReason}`] : []),
    ...(source.tokenSet ? ['a token is set for it'] : []),
    ...(source.providerSet ? ['a credential provider is named, and this view never runs one'] : []),
  ].join(' · ');
}

/** The projects that use the source, on a line of their own, the first few in the sentence. */
function usedBy(source: {
  readonly key: string;
  readonly usedBy: readonly string[];
}): Pick<SourceRowModel, 'names'> {
  return source.usedBy.length > 0
    ? { names: { before: 'Used by ', key: `source-used-by:${source.key}`, names: source.usedBy } }
    : {};
}
