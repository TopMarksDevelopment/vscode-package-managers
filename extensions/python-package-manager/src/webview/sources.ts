import type { Child } from '../../../../src/family/webview/dom';
import type { SourceRowModel } from '../../../../src/family/webview/sourceList';
import { openFileButton, renderSourceList } from '../../../../src/family/webview/sourceList';
import type { IndexSource } from '../shared/model';

export interface SourceActions {
  readonly open: (uri: string) => void;
  readonly openUserConfig: (tool: 'pip' | 'uv') => void;
}

/** Whether a row has an Open button, which is when the warning about what Open shows applies. */
export function hasOpenButton(sources: readonly IndexSource[]): boolean {
  return sources.some((source) => source.file !== undefined || source.userFile !== undefined);
}

/**
 * The places packages come from: PyPI and each index a tool is configured with. A row says what the
 * index is, the host of its address and where it is declared, never the address, a user name or a
 * password. Open shows the file that declares it.
 */
export function renderIndexSources(
  sources: readonly IndexSource[],
  actions: SourceActions,
): HTMLElement {
  return renderSourceList(
    'Indexes',
    sources.map((source): SourceRowModel => ({
      actions: [openAction(source, actions)],
      location: [
        ...(source.tool ? [source.tool] : []),
        source.kind,
        ...(source.place ? [source.place] : []),
      ].join(' · '),
      name: source.name,
      ...usedBy(source),
      origin: originOf(source),
    })),
  );
}

function openAction(source: IndexSource, actions: SourceActions): Child {
  if (source.file) {
    const { uri } = source.file;

    return openFileButton({
      key: `source-open:${source.key}`,
      name: `Open ${source.origin}`,
      onOpen: () => actions.open(uri),
    });
  }

  const tool = source.userFile;

  return tool
    ? openFileButton({
        key: `source-open:${source.key}`,
        name: `Open your own ${tool} configuration`,
        onOpen: () => actions.openUserConfig(tool),
      })
    : undefined;
}

function originOf(source: IndexSource): string {
  const declared = source.origin === 'Built in' ? 'Built in' : `Declared in ${source.origin}`;

  return [
    declared,
    ...(source.reason ? [source.reason] : []),
    ...(source.credentialSet ? ['a credential is sent to it'] : []),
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
