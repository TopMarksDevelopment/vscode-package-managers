import { button } from '../../../../src/family/webview/dom';
import type { Child } from '../../../../src/family/webview/dom';
import type { SourceRowModel } from '../../../../src/family/webview/sourceList';
import { renderSourceList } from '../../../../src/family/webview/sourceList';
import type { RepositorySource } from '../shared/model';
import type { ChangeState } from '../../../../src/family/webview/changeState';
import { titleReason } from '../../../../src/family/webview/changeState';

export interface SourceActions {
  readonly choosePackagist: () => void;
  readonly open: (uri: string) => void;
  readonly remove: (projectUri: string, id: string) => void;
}

/**
 * The places packages come from: each project's repositories, the global ones and Packagist. A row
 * says the type, the host of its address (or the folder of a local one) and where it is declared,
 * never the address itself, and only whether a credential is set for its host. A repository the
 * host says can be removed has Remove; a project's other repositories have Open, to change them in
 * `composer.json`, and the reason they cannot be removed here.
 */
export function renderRepositorySources(
  sources: readonly RepositorySource[],
  actions: SourceActions,
  change: ChangeState,
): HTMLElement {
  return renderSourceList(
    'Package repositories',
    sources.map((source): SourceRowModel => ({
      actions: [rowAction(source, actions, change)],
      location:
        source.scope === 'default'
          ? 'composer (the public repository)'
          : [source.type, ...(source.place ? [source.place] : [])].join(' · '),
      name: source.scope === 'default' ? 'Packagist' : (source.id ?? `${source.type} repository`),
      origin: originOf(source),
      ...(source.scope === 'default' ? { status: { enabled: source.enabled === true } } : {}),
    })),
  );
}

function rowAction(source: RepositorySource, actions: SourceActions, change: ChangeState): Child {
  const { id, project } = source;

  if (source.scope === 'default') {
    return button('Choose projects…', actions.choosePackagist, {
      attributes: { 'aria-label': 'Choose the projects that use Packagist' },
      className: 'secondary',
      disabled: !change.writable,
      key: 'source-packagist',
      title: titleReason(change),
    });
  }

  if (!project) {
    return undefined;
  }

  if (id === undefined || source.removeBlockedReason !== undefined) {
    return button('Open', () => actions.open(project.uri), {
      attributes: { 'aria-label': `Open ${project.name}'s composer.json` },
      className: 'secondary',
      key: `source-open:${source.key}`,
    });
  }

  return button('Remove', () => actions.remove(project.uri, id), {
    attributes: { 'aria-label': `Remove ${id} from ${project.name}` },
    className: 'secondary',
    disabled: !change.writable,
    key: `source-remove:${source.key}`,
    title: titleReason(change),
  });
}

function originOf(source: RepositorySource): string {
  const declared =
    source.scope === 'default'
      ? 'Used unless a project switches it off, and for Browse'
      : source.scope === 'global'
        ? 'Declared in your global config.json'
        : `Declared in ${source.project?.name ?? 'a project'}`;

  return [
    declared,
    ...(source.reason ? [source.reason] : []),
    ...(source.options ? [source.options] : []),
    ...(source.removeBlockedReason ? [source.removeBlockedReason] : []),
    ...(source.hasCredential ? ['a credential is set for its host'] : []),
  ].join(' · ');
}
