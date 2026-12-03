import { Credentials } from '../../extension/credentials';
import { composeRepositories, parseRepositories } from '../../extension/repositories';
import type { ProjectSources } from '../../extension/sources';

/**
 * The repositories of the named projects, as `composer.json` would write them (and the global
 * `config.json` for `global`), composed the way the host does. A project not named has Packagist
 * only.
 */
export function sourcesOf(
  declared: Readonly<Record<string, unknown>>,
  options: { readonly global?: unknown; readonly ignored?: Readonly<Record<string, number>> } = {},
): Map<string, ProjectSources> {
  return new Map(
    Object.entries(declared).map(([name, repositories]) => [
      `file:///${name}/composer.json`,
      {
        credentials: Credentials.none,
        ignored: options.ignored?.[name] ?? 0,
        slots: composeRepositories([
          { directives: parseRepositories(options.global ?? []), origin: 'global' },
          { directives: parseRepositories(repositories), origin: 'project' },
        ]),
      },
    ]),
  );
}

export const composerRepository = (
  url: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> => ({ type: 'composer', url, ...extra });
