import type { SourceRowModel } from '../../../../src/family/webview/sourceList';
import { renderSourceList } from '../../../../src/family/webview/sourceList';
import type { DartSource } from '../shared/model';

const KINDS: Readonly<Record<DartSource['kind'], string>> = {
  default: 'Default repository',
  hosted: 'Hosted repository',
  tokens: 'Token file',
};

/**
 * Where packages are looked up and which of them get a token: the default repository, each hosted
 * address the projects name, then the user's pub-tokens.json. Read-only, with no Open: neither the
 * environment nor the token file is the extension's to show or write. A row says a host, never an
 * address, a token or a variable's value.
 */
export function renderDartSources(sources: readonly DartSource[]): HTMLElement {
  return renderSourceList(
    'Repositories and tokens',
    sources.map((source): SourceRowModel => ({
      actions: [],
      location:
        source.kind === 'tokens'
          ? KINDS.tokens
          : `${KINDS[source.kind]} · ${source.queried ? 'asked' : 'not asked'}`,
      name: source.name,
      ...usedBy(source),
      origin: [
        source.origin,
        ...(source.token ? [source.token] : []),
        ...(source.reason ? [source.reason] : []),
      ].join(' · '),
    })),
  );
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
