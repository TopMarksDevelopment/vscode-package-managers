import { formatCount } from '../../../../src/family/text';
import type { Child } from '../../../../src/family/webview/dom';
import type { SourceRowModel } from '../../../../src/family/webview/sourceList';
import { openFileButton, renderSourceList } from '../../../../src/family/webview/sourceList';
import type { GoSource } from '../shared/model';

export interface SourceActions {
  readonly openUserConfig: () => void;
}

/** What a kind is called on a row. */
const KINDS: Readonly<Record<GoSource['kind'], string>> = {
  credentials: 'credentials',
  direct: 'version control',
  noproxy: 'GONOPROXY',
  nosumdb: 'GONOSUMDB',
  off: 'stops the list',
  private: 'GOPRIVATE',
  proxy: 'module proxy',
};

/** Whether a row has an Open button, which is when the warning about what Open shows applies. */
export function hasOpenButton(sources: readonly GoSource[]): boolean {
  return sources.some((source) => source.userFile === true);
}

/**
 * Where modules are looked up and what is private: the user's own `GOPROXY` entries in order, the
 * patterns of `GOPRIVATE`, `GONOPROXY` and `GONOSUMDB` with the modules of the workspace each covers,
 * and where credentials come from. A row says a host or a pattern and where it is set, never an
 * address, a user name, a password or a path. Open shows the user's own `go env` file.
 */
export function renderGoSources(sources: readonly GoSource[], actions: SourceActions): HTMLElement {
  return renderSourceList(
    'Proxies, patterns and credentials',
    sources.map((source): SourceRowModel => ({
      actions: [openAction(source, actions)],
      location:
        source.kind === 'proxy' && source.queried ? `${KINDS.proxy} · asked` : KINDS[source.kind],
      name: source.name,
      ...covered(source),
      origin: originOf(source),
    })),
  );
}

function openAction(source: GoSource, actions: SourceActions): Child {
  return source.userFile
    ? openFileButton({
        key: `source-open:${source.key}`,
        name: 'Open your own Go configuration',
        onOpen: actions.openUserConfig,
      })
    : undefined;
}

function originOf(source: GoSource): string {
  return [
    source.origin,
    ...(source.coverCount === 0 ? ['Covers none of the modules in this workspace'] : []),
    ...(source.credentialFrom
      ? [`A credential from your ${source.credentialFrom} is sent to it`]
      : []),
    ...(source.reason ? [source.reason] : []),
  ].join(' · ');
}

/** The workspace's modules a pattern covers, on a line of their own, the first few in the sentence. */
function covered(source: GoSource): Pick<SourceRowModel, 'names'> {
  const covers = source.covers ?? [];

  return source.coverCount !== undefined && covers.length > 0
    ? {
        names: {
          before: `Covers ${formatCount(source.coverCount, 'module')}: `,
          key: `source-covers:${source.key}`,
          names: covers,
        },
      }
    : {};
}
