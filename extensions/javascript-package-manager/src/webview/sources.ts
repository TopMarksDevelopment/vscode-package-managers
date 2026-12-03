import { button } from '../../../../src/family/webview/dom';
import type { SourceRowModel } from '../../../../src/family/webview/sourceList';
import { openFileButton, renderSourceList } from '../../../../src/family/webview/sourceList';
import type { RegistrySource } from '../shared/model';

export interface SourceActions {
  readonly open: (uri: string) => void;
  readonly remove: (source: RegistrySource) => void;
}

/** Whether a registry has a file to open, and so an Open button, which the Sources note describes. */
export function hasOpenButton(source: RegistrySource): boolean {
  return Boolean(source.origin.uri);
}

/**
 * The registries in use. A row says the host of its registry, never the address, and only whether a
 * credential is set. They are edited in the workspace `.npmrc`; other files can only be opened.
 */
export function renderRegistrySources(
  sources: readonly RegistrySource[],
  trusted: boolean,
  busy: boolean,
  actions: SourceActions,
): HTMLElement {
  return renderSourceList(
    'Package registries',
    sources.map((source): SourceRowModel => {
      const { origin } = source;
      const declared = origin.uri ? `Declared in ${origin.label}` : 'Used when no .npmrc names one';
      // Said in the row, since it is why Remove is disabled and a tooltip on a disabled button is
      // not reachable from the keyboard.
      const blockedReason = origin.editable
        ? undefined
        : origin.uri
          ? 'This view does not edit it. Open it to change it.'
          : 'Add a registry to override the public one.';

      return {
        actions: [
          hasOpenButton(source)
            ? openFileButton({
                key: `source-open:${source.key}`,
                name: `Open ${origin.label}`,
                onOpen: () => actions.open(origin.uri as string),
              })
            : undefined,
          button('Remove', () => actions.remove(source), {
            className: 'danger',
            disabled: !trusted || busy || !origin.editable,
            key: `source-remove:${source.key}`,
            title: blockedReason,
          }),
        ],
        location: source.place,
        name: source.scope ? `${source.scope} packages` : 'Default registry',
        origin: [
          declared,
          ...(blockedReason ? [blockedReason] : []),
          ...(source.hasCredential ? ['signed in with a token from .npmrc'] : []),
        ].join(' · '),
      };
    }),
  );
}
