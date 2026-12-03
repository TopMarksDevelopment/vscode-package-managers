import type { Child } from '../../../../src/family/webview/dom';
import type { SourceRowModel } from '../../../../src/family/webview/sourceList';
import { openFileButton, renderSourceList } from '../../../../src/family/webview/sourceList';
import type { MavenSource, SettingsFileName } from '../shared/model';

export interface SourceActions {
  readonly openSettings: (file: SettingsFileName) => void;
}

/** What a kind is called on a row. */
const KINDS: Readonly<Record<MavenSource['kind'], string>> = {
  blocked: 'nothing asked',
  central: 'Maven Central',
  mirror: 'mirror',
  pomRepositories: 'never asked',
  repository: 'repository',
  settingsFile: 'never read',
};

const FILE_NAMES: Readonly<Record<SettingsFileName, string>> = {
  global: 'Open Maven’s conf/settings.xml',
  user: 'Open your ~/.m2/settings.xml',
};

/** Whether a row has an Open button, which is when the warning about what Open shows applies. */
export function hasOpenButton(sources: readonly MavenSource[]): boolean {
  return sources.some((source) => source.file !== undefined);
}

/**
 * Where POMs and versions come from: the repositories asked, in the order Maven asks them, then
 * what a repository supplies and is never used. A row says an id and a host, where it is declared,
 * whether a credential goes with it (never which, or what) and its last refusal, never an address,
 * a user name, a password or a path. Open shows the user's own settings file.
 */
export function renderMavenSources(
  sources: readonly MavenSource[],
  actions: SourceActions,
): HTMLElement {
  return renderSourceList(
    'Repositories',
    sources.map((source): SourceRowModel => ({
      actions: [openAction(source, actions)],
      location: source.queried
        ? `${source.location} · ${KINDS[source.kind]} · asked`
        : `${source.location} · ${KINDS[source.kind]}`,
      name: source.name,
      origin: [source.origin, source.credential, source.answered, source.reason]
        .filter((part): part is string => part !== undefined && part !== '')
        .join(' · '),
    })),
  );
}

function openAction(source: MavenSource, actions: SourceActions): Child {
  const { file } = source;

  return file
    ? openFileButton({
        key: `source-open:${source.key}`,
        name: FILE_NAMES[file],
        onOpen: () => actions.openSettings(file),
      })
    : undefined;
}
